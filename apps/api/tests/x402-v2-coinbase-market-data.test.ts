import { describe, expect, it, vi } from "vitest";
import {
  createCoinbaseMarketDataProvider,
  type CoinbaseMarketDataProviderOptions,
} from "../src/x402/v2/coinbase-market-data.js";

function spotResponse(amount: string, base?: string): Pick<Response, "ok" | "json"> {
  return {
    ok: true,
    async json() {
      return { data: { amount, currency: "USD", ...(base ? { base } : {}) } };
    },
  };
}

function testProvider(
  fetcher: NonNullable<CoinbaseMarketDataProviderOptions["fetcher"]>,
  options: Omit<CoinbaseMarketDataProviderOptions, "fetcher"> = {},
) {
  return createCoinbaseMarketDataProvider({ fetcher, ...options });
}

describe("Coinbase x402 market-data provider", () => {
  it("returns validated BTC and ETH spot prices from the documented response shape", async () => {
    const fetcher = vi.fn(async (input: string | URL) => {
      const url = String(input);
      return url.includes("BTC-USD")
        ? spotResponse("67234.125", "BTC")
        : spotResponse("3542.50"); // Coinbase docs' spot response does not require the optional base field.
    });
    const provider = testProvider(fetcher, { now: () => Date.parse("2026-12-08T08:00:00.000Z") });

    await expect(provider.getFreshSnapshot()).resolves.toMatchObject({
      provider: "Coinbase Data API",
      timestamp: "2026-12-08T08:00:00.000Z",
      quoteCurrency: "USD",
      indicativeOnly: true,
      assets: [
        { symbol: "BTC", priceUsd: "67234.125" },
        { symbol: "ETH", priceUsd: "3542.50" },
      ],
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.coinbase.com/v2/prices/BTC-USD/spot",
      expect.objectContaining({ method: "GET", headers: { accept: "application/json" } }),
    );
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.coinbase.com/v2/prices/ETH-USD/spot",
      expect.objectContaining({ method: "GET", headers: { accept: "application/json" } }),
    );
  });

  it("reuses only the short fresh snapshot and refreshes after the configured age", async () => {
    let clock = Date.parse("2026-12-08T08:00:00.000Z");
    const fetcher = vi.fn(async (input: string | URL) =>
      spotResponse(String(input).includes("BTC-USD") ? "67000" : "3500"),
    );
    const provider = testProvider(fetcher, { now: () => clock, freshnessMs: 2_000 });

    const first = await provider.getFreshSnapshot();
    const cached = await provider.getFreshSnapshot();
    expect(cached).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(2);

    clock += 2_001;
    const refreshed = await provider.getFreshSnapshot();
    expect(refreshed).not.toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("collapses concurrent refreshes into one upstream request per asset", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fetcher = vi.fn(async (input: string | URL) => {
      await gate;
      return spotResponse(String(input).includes("BTC-USD") ? "67000" : "3500");
    });
    const provider = testProvider(fetcher);

    const firstPromise = provider.getFreshSnapshot();
    const secondPromise = provider.getFreshSnapshot();
    expect(fetcher).toHaveBeenCalledTimes(2);
    release();
    const [first, second] = await Promise.all([firstPromise, secondPromise]);

    expect(second).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("fails closed on upstream errors and invalid or mismatched response data", async () => {
    const unavailable = testProvider(vi.fn(async () => ({
      ok: false,
      async json() { return {}; },
    })));
    await expect(unavailable.getFreshSnapshot()).rejects.toThrow("coinbase_market_data_unavailable");

    const invalidEth = testProvider(vi.fn(async (input: string | URL) =>
      String(input).includes("BTC-USD")
        ? spotResponse("67000", "BTC")
        : spotResponse("NaN", "ETH"),
    ));
    await expect(invalidEth.getFreshSnapshot()).rejects.toThrow("coinbase_market_data_unavailable");

    const mismatchedBase = testProvider(vi.fn(async (input: string | URL) =>
      String(input).includes("BTC-USD")
        ? spotResponse("67000", "ETH")
        : spotResponse("3500", "ETH"),
    ));
    await expect(mismatchedBase.getFreshSnapshot()).rejects.toThrow("coinbase_market_data_unavailable");
  });

  it("rejects unsafe cache and timeout settings", () => {
    expect(() => createCoinbaseMarketDataProvider({ freshnessMs: 10_001 })).toThrow(
      "freshness window must be between 0 and 10000 ms",
    );
    expect(() => createCoinbaseMarketDataProvider({ requestTimeoutMs: 99 })).toThrow(
      "request timeout must be between 100 and 10000 ms",
    );
  });
});
