export interface CoinbaseSpotQuote {
  symbol: "BTC" | "ETH";
  priceUsd: string;
}

export interface CoinbaseMarketDataSnapshot {
  provider: "Coinbase Data API";
  timestamp: string;
  quoteCurrency: "USD";
  indicativeOnly: true;
  assets: CoinbaseSpotQuote[];
}

interface CoinbaseSpotResponse {
  data?: {
    amount?: unknown;
    base?: unknown;
    currency?: unknown;
  };
}

export interface CoinbaseMarketDataProviderOptions {
  fetcher?: (input: string | URL, init?: RequestInit) => Promise<Pick<Response, "ok" | "json">>;
  now?: () => number;
  freshnessMs?: number;
  requestTimeoutMs?: number;
}

const PAIRS = [
  { symbol: "BTC", pair: "BTC-USD" },
  { symbol: "ETH", pair: "ETH-USD" },
] as const;
const API_BASE = "https://api.coinbase.com/v2/prices";
const POSITIVE_DECIMAL = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;

function parsePrice(value: unknown): string {
  if (typeof value !== "string" || !POSITIVE_DECIMAL.test(value) || !/[1-9]/.test(value)) {
    throw new Error("Coinbase spot response contains an invalid amount");
  }
  return value;
}

async function fetchSpot(
  symbol: "BTC" | "ETH",
  pair: string,
  fetcher: NonNullable<CoinbaseMarketDataProviderOptions["fetcher"]>,
  timeoutMs: number,
): Promise<CoinbaseSpotQuote> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(`${API_BASE}/${pair}/spot`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("Coinbase spot endpoint returned a non-success status");
    const body = await response.json() as CoinbaseSpotResponse;
    if ((body.data?.base !== undefined && body.data.base !== symbol) || body.data?.currency !== "USD") {
      throw new Error("Coinbase spot response has unexpected currency pair metadata");
    }
    return { symbol, priceUsd: parsePrice(body.data?.amount) };
  } catch {
    throw new Error("coinbase_market_data_unavailable");
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Fetch a current spot snapshot from Coinbase's unauthenticated public Data API.
 * No hard-coded/sample fallback is returned: unavailable upstream data fails closed.
 */
export function createCoinbaseMarketDataProvider(
  options: CoinbaseMarketDataProviderOptions = {},
): { getFreshSnapshot(): Promise<CoinbaseMarketDataSnapshot> } {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  const freshnessMs = options.freshnessMs ?? 2_000;
  const requestTimeoutMs = options.requestTimeoutMs ?? 2_500;
  if (!Number.isSafeInteger(freshnessMs) || freshnessMs < 0 || freshnessMs > 10_000) {
    throw new TypeError("Coinbase market-data freshness window must be between 0 and 10000 ms");
  }
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 100 || requestTimeoutMs > 10_000) {
    throw new TypeError("Coinbase market-data request timeout must be between 100 and 10000 ms");
  }

  let cached: { savedAt: number; snapshot: CoinbaseMarketDataSnapshot } | undefined;
  let inFlight: Promise<CoinbaseMarketDataSnapshot> | undefined;

  return {
    async getFreshSnapshot() {
      const startedAt = now();
      if (cached && startedAt - cached.savedAt >= 0 && startedAt - cached.savedAt <= freshnessMs) {
        return cached.snapshot;
      }
      if (inFlight) return inFlight;

      inFlight = Promise.all(PAIRS.map(({ symbol, pair }) =>
        fetchSpot(symbol, pair, fetcher, requestTimeoutMs),
      )).then((assets) => {
        const snapshot: CoinbaseMarketDataSnapshot = {
          provider: "Coinbase Data API",
          timestamp: new Date(now()).toISOString(),
          quoteCurrency: "USD",
          indicativeOnly: true,
          assets,
        };
        cached = { savedAt: now(), snapshot };
        return snapshot;
      }).finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    },
  };
}
