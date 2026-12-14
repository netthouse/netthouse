import Fastify from "fastify";
import cors from "@fastify/cors";
import { describe, expect, it, vi } from "vitest";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  x402HTTPClient,
} from "@x402/core/http";
import { x402Client } from "@x402/core/client";
import type { SettleResponse } from "@x402/core/types";
import {
  createFeeSplitClientHandler,
  createNetthouseX402V2Client,
} from "@netthouse/sdk/x402-v2";
import {
  FEE_SPLIT_FACILITATOR_PREFIX,
  LOCAL_FEE_SPLIT_RESOURCE_PATH,
  registerLocalFeeSplitV2Routes,
  registerFeeSplitV2Routes,
} from "../src/x402/v2/fastify.js";
import { createFeeSplitFacilitatorHandler } from "../src/x402/v2/fee-split-facilitator.js";
import { createFeeSplitServerHandler } from "../src/x402/v2/fee-split-server.js";
import type { FeeSplitSettlementAdapter } from "../src/x402/v2/fee-split-facilitator.js";
import { FeeSplitSettlementStateInconsistentError } from "../src/x402/v2/settlement-store.js";
import { createCoinbaseMarketDataProvider } from "../src/x402/v2/coinbase-market-data.js";
import {
  COINBASE_MARKET_DATA_RESOURCE_PATH,
  createCoinbaseMarketDataResourceRoute,
} from "../src/x402/v2/coinbase-market-data-route.js";
import {
  ASSET,
  BUYER_ACCOUNT,
  FEE_RECIPIENT_ACCOUNT,
  NETWORK,
  NOW,
  QUOTE_ACCOUNT,
  RELAYER_ACCOUNT,
  SELLER_ACCOUNT,
  SPLITTER,
} from "./fixtures/x402-v2.js";

const TX_HASH = `0x${"c".repeat(64)}`;

async function makeApp(
  adapterOverride?: FeeSplitSettlementAdapter,
  settleFailureRateLimit?: { maxFailures: number; windowMs: number },
  facilitatorNowSeconds = NOW,
  serverNowSeconds: () => number = () => NOW,
) {
  const adapter: FeeSplitSettlementAdapter = adapterOverride ?? {
    simulate: vi.fn().mockResolvedValue(undefined),
    settle: vi.fn(async (call): Promise<SettleResponse> => ({
      success: true,
      transaction: TX_HASH,
      network: call.network,
      payer: call.authorization.from,
      amount: call.quote.gross,
      extra: { fee: "5000", sellerNet: "45000" },
    })),
  };
  const serverHandler = createFeeSplitServerHandler({
    network: NETWORK,
    asset: ASSET,
    splitter: SPLITTER,
    assetDomainName: "USD Coin",
    quoteSigner: QUOTE_ACCOUNT,
    nowSeconds: serverNowSeconds,
    resolvePolicy: () => ({
      seller: SELLER_ACCOUNT.address,
      feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
      feeBps: 1_000,
      policyId: "org-local",
      policyVersion: 3,
    }),
  });
  const facilitatorHandler = createFeeSplitFacilitatorHandler({
    network: NETWORK,
    asset: ASSET,
    splitter: SPLITTER,
    feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
    assetDomainName: "USD Coin",
    quoteSigner: QUOTE_ACCOUNT.address,
    relayerAddress: RELAYER_ACCOUNT.address,
    adapter,
    nowSeconds: () => facilitatorNowSeconds,
  });

  const app = Fastify();
  await app.register(cors, {
    origin: ["http://localhost:3000"],
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "PAYMENT-SIGNATURE"],
    exposedHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE"],
  });
  await registerLocalFeeSplitV2Routes(app, {
    network: NETWORK,
    asset: ASSET,
    splitter: SPLITTER,
    serverHandler,
    facilitatorHandler,
    ...(settleFailureRateLimit ? { settleFailureRateLimit } : {}),
  });
  await app.ready();
  return { app, adapter };
}

async function makeClientPayload(paymentRequiredHeader: string) {
  const httpClient = new x402HTTPClient(
    x402Client.fromConfig({
      schemes: [{
        network: NETWORK,
        client: createFeeSplitClientHandler({
          network: NETWORK,
          asset: ASSET,
          splitter: SPLITTER,
          feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
          assetDomainName: "USD Coin",
          quoteSigner: QUOTE_ACCOUNT.address,
          account: BUYER_ACCOUNT,
          nowSeconds: () => NOW,
        }),
      }],
      spendControls: {
        allowedAssets: [{ network: NETWORK, asset: ASSET, maxAmountPerPayment: "1000000" }],
      },
    }),
  );
  const paymentRequired = decodePaymentRequiredHeader(paymentRequiredHeader);
  return { httpClient, paymentRequired, payload: await httpClient.createPaymentPayload(paymentRequired) };
}

describe("local x402 v2 Fastify bridge", () => {
  it("runs preflight before payment, pins the canonical challenge URL, and serves its captured snapshot", async () => {
    const adapter: FeeSplitSettlementAdapter = {
      simulate: vi.fn().mockResolvedValue(undefined),
      settle: vi.fn(async (call): Promise<SettleResponse> => ({
        success: true,
        transaction: TX_HASH,
        network: call.network,
        payer: call.authorization.from,
        amount: call.quote.gross,
        extra: { fee: "5000", sellerNet: "45000" },
      })),
    };
    const serverHandler = createFeeSplitServerHandler({
      network: NETWORK,
      asset: ASSET,
      splitter: SPLITTER,
      assetDomainName: "USD Coin",
      quoteSigner: QUOTE_ACCOUNT,
      nowSeconds: () => NOW,
      resolvePolicy: () => ({
        seller: SELLER_ACCOUNT.address,
        feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
        feeBps: 1_000,
        policyId: "org-market-data",
        policyVersion: 1,
      }),
    });
    const facilitatorHandler = createFeeSplitFacilitatorHandler({
      network: NETWORK,
      asset: ASSET,
      splitter: SPLITTER,
      feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
      assetDomainName: "USD Coin",
      quoteSigner: QUOTE_ACCOUNT.address,
      relayerAddress: RELAYER_ACCOUNT.address,
      adapter,
      nowSeconds: () => NOW,
    });
    const app = Fastify();
    const path = COINBASE_MARKET_DATA_RESOURCE_PATH;
    let upstreamAvailable = false;
    const marketDataProvider = createCoinbaseMarketDataProvider({
      fetcher: vi.fn(async (input: string | URL) => {
        if (!upstreamAvailable) return { ok: false, async json() { return {}; } };
        return {
          ok: true,
          async json() {
            return String(input).includes("BTC-USD")
              ? { data: { amount: "67000", currency: "USD", base: "BTC" } }
              : { data: { amount: "3500", currency: "USD", base: "ETH" } };
          },
        };
      }),
    });
    const marketDataResource = createCoinbaseMarketDataResourceRoute({ price: "$0.05 USDC", provider: marketDataProvider });
    const originalPreflight = marketDataResource.preflight;
    if (!originalPreflight) throw new Error("Market-data resource preflight is required");
    let observedRequestOrigin: { host: string; protocol: string } | undefined;
    marketDataResource.preflight = async (request) => {
      observedRequestOrigin = { host: request.host, protocol: request.protocol };
      return originalPreflight(request);
    };
    await registerFeeSplitV2Routes(app, {
      network: NETWORK,
      asset: ASSET,
      splitter: SPLITTER,
      serverHandler,
      facilitatorHandler,
      resource: marketDataResource,
    });
    await app.ready();
    try {
      const unavailable = await app.inject({ method: "GET", url: path });
      expect(unavailable.statusCode).toBe(503);
      expect(unavailable.json()).toEqual({ error: "resource_unavailable" });
      expect(unavailable.headers["payment-required"]).toBeUndefined();

      upstreamAvailable = true;
      const challenge = await app.inject({
        method: "GET",
        url: path,
        headers: {
          host: "attacker.invalid",
          "x-forwarded-host": "spoofed.example",
          "x-forwarded-proto": "https",
        },
      });
      expect(challenge.statusCode).toBe(402);
      expect(challenge.headers["payment-required"]).toBeDefined();
      const paymentRequired = decodePaymentRequiredHeader(String(challenge.headers["payment-required"]));
      expect(paymentRequired.resource.url).toBe("https://api.netthouse.com/x402/v2/market-data");
      expect(observedRequestOrigin).toEqual({ host: "attacker.invalid", protocol: "http" });
      const challengeWithQuery = await app.inject({
        method: "GET",
        url: `${path}?source=client`,
        headers: {
          host: "attacker.invalid",
          "x-forwarded-host": "spoofed.example",
          "x-forwarded-proto": "https",
        },
      });
      expect(challengeWithQuery.statusCode).toBe(402);
      expect(decodePaymentRequiredHeader(String(challengeWithQuery.headers["payment-required"])).resource.url)
        .toBe("https://api.netthouse.com/x402/v2/market-data");
      const { httpClient, payload } = await makeClientPayload(String(challenge.headers["payment-required"]));
      const paid = await app.inject({
        method: "GET",
        url: path,
        headers: httpClient.encodePaymentSignatureHeader(payload),
      });
      expect(paid.statusCode).toBe(200);
      expect(paid.json()).toMatchObject({
        provider: "Coinbase Data API",
        quoteCurrency: "USD",
        indicativeOnly: true,
        assets: [
          { symbol: "BTC", priceUsd: "67000" },
          { symbol: "ETH", priceUsd: "3500" },
        ],
      });
      expect(adapter.settle).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it("returns a signed v2 challenge and exposes standard payment headers through CORS", async () => {
    const { app } = await makeApp();
    try {
      const challenge = await app.inject({
        method: "GET",
        url: LOCAL_FEE_SPLIT_RESOURCE_PATH,
        headers: { origin: "http://localhost:3000" },
      });
      expect(challenge.statusCode).toBe(402);
      expect(challenge.headers["payment-required"]).toBeDefined();
      expect(challenge.headers["access-control-expose-headers"]).toContain("PAYMENT-REQUIRED");

      const paymentRequired = decodePaymentRequiredHeader(String(challenge.headers["payment-required"]));
      expect(paymentRequired.x402Version).toBe(2);
      expect(paymentRequired.accepts[0]).toMatchObject({
        scheme: "exact",
        network: NETWORK,
        amount: "50000",
        asset: ASSET,
        payTo: SPLITTER,
        extra: {
          assetTransferMethod: "netthouse-fee-split",
          name: "USD Coin",
          version: "2",
        },
      });
      expect(paymentRequired.accepts[0]?.extra?.feeSplitQuote).toBeDefined();

      const preflight = await app.inject({
        method: "OPTIONS",
        url: LOCAL_FEE_SPLIT_RESOURCE_PATH,
        headers: {
          origin: "http://localhost:3000",
          "access-control-request-method": "GET",
          "access-control-request-headers": "PAYMENT-SIGNATURE",
        },
      });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers["access-control-allow-headers"]?.toLowerCase()).toContain("payment-signature");
    } finally {
      await app.close();
    }
  });

  it("retries the first client payment with the same signature until HTTP 200 data is delivered", async () => {
    let finalityReached = false;
    let successfulSettlementCount = 0;
    const adapter: FeeSplitSettlementAdapter = {
      simulate: vi.fn().mockResolvedValue(undefined),
      settle: vi.fn(async (call): Promise<SettleResponse> => {
        if (!finalityReached) {
          return {
            success: false,
            errorReason: "settlement_pending",
            transaction: TX_HASH,
            network: call.network,
            payer: call.authorization.from,
            amount: call.quote.gross,
          };
        }
        successfulSettlementCount += 1;
        return {
          success: true,
          transaction: TX_HASH,
          network: call.network,
          payer: call.authorization.from,
          amount: call.quote.gross,
        };
      }),
    };
    const { app } = await makeApp(adapter);
    const paymentSignatures: string[] = [];
    let paidHttpRequests = 0;
    const loopbackFetch: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const signature = request.headers.get("PAYMENT-SIGNATURE");
      if (signature) {
        paymentSignatures.push(signature);
        paidHttpRequests += 1;
      }
      const url = new URL(request.url);
      const injected = await app.inject({
        method: request.method as "GET",
        url: `${url.pathname}${url.search}`,
        headers: Object.fromEntries(request.headers.entries()),
      });
      if (signature && paidHttpRequests === 1) finalityReached = true;
      const headers = new Headers();
      for (const [name, value] of Object.entries(injected.headers)) {
        if (typeof value === "string") headers.set(name, value);
        else if (Array.isArray(value)) headers.set(name, value.join(", "));
      }
      return new Response(injected.body, { status: injected.statusCode, headers });
    };
    const client = createNetthouseX402V2Client({
      privateKey: `0x${"0".repeat(63)}2`,
      network: NETWORK,
      asset: ASSET,
      splitter: SPLITTER,
      feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
      assetDomainName: "USD Coin",
      quoteSigner: QUOTE_ACCOUNT.address,
      nowSeconds: () => NOW,
      maxAmountPerPayment: "50000",
      maxSettlementWaitMs: 1_000,
      settlementRetryIntervalMs: 1,
      fetch: loopbackFetch,
    });

    try {
      const result = await client.fetch(`http://localhost${LOCAL_FEE_SPLIT_RESOURCE_PATH}`);

      expect(result.response.status).toBe(200);
      expect(result.paid).toBe(true);
      expect(await result.response.json()).toMatchObject({
        data: { type: "local-fee-split-test", network: NETWORK },
      });
      expect(result.settlement).toMatchObject({ success: true, transaction: TX_HASH });
      expect(paidHttpRequests).toBeGreaterThanOrEqual(2);
      expect(new Set(paymentSignatures).size).toBe(1);
      expect(successfulSettlementCount).toBe(1);
      expect(adapter.simulate).toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns a fresh challenge for malformed accepted requirements instead of a 500", async () => {
    const { app } = await makeApp();
    try {
      const malformedHeader = Buffer.from(JSON.stringify({
        x402Version: 2,
        accepted: {
          scheme: "exact",
          network: NETWORK,
          amount: "50000",
          maxTimeoutSeconds: 60,
        },
      })).toString("base64");
      const response = await app.inject({
        method: "GET",
        url: LOCAL_FEE_SPLIT_RESOURCE_PATH,
        headers: { "PAYMENT-SIGNATURE": malformedHeader },
      });

      expect(response.statusCode).toBe(402);
      expect(response.headers["payment-required"]).toBeDefined();
    } finally {
      await app.close();
    }
  });

  it("completes two independent same-buyer payments with fresh one-time quote nonces", async () => {
    const { app, adapter } = await makeApp();
    try {
      const firstChallenge = await app.inject({ method: "GET", url: LOCAL_FEE_SPLIT_RESOURCE_PATH });
      const firstClient = await makeClientPayload(String(firstChallenge.headers["payment-required"]));
      const firstEnvelope = firstClient.paymentRequired.accepts[0]?.extra?.feeSplitQuote as { quote: { salt: string } };
      const firstPaid = await app.inject({
        method: "GET",
        url: LOCAL_FEE_SPLIT_RESOURCE_PATH,
        headers: firstClient.httpClient.encodePaymentSignatureHeader(firstClient.payload),
      });

      const secondChallenge = await app.inject({ method: "GET", url: LOCAL_FEE_SPLIT_RESOURCE_PATH });
      const secondClient = await makeClientPayload(String(secondChallenge.headers["payment-required"]));
      const secondEnvelope = secondClient.paymentRequired.accepts[0]?.extra?.feeSplitQuote as { quote: { salt: string } };
      const secondPaid = await app.inject({
        method: "GET",
        url: LOCAL_FEE_SPLIT_RESOURCE_PATH,
        headers: secondClient.httpClient.encodePaymentSignatureHeader(secondClient.payload),
      });

      expect(firstChallenge.statusCode).toBe(402);
      expect(secondChallenge.statusCode).toBe(402);
      expect(firstEnvelope.quote.salt).not.toBe(secondEnvelope.quote.salt);
      expect(firstClient.payload.payload.authorization.from).toBe(BUYER_ACCOUNT.address);
      expect(secondClient.payload.payload.authorization.from).toBe(BUYER_ACCOUNT.address);
      expect(firstClient.payload.payload.authorization.nonce).not.toBe(secondClient.payload.payload.authorization.nonce);
      expect(firstPaid.statusCode).toBe(200);
      expect(decodePaymentResponseHeader(String(firstPaid.headers["payment-response"]))).toMatchObject({ success: true });
      expect(secondPaid.statusCode).toBe(200);
      expect(decodePaymentResponseHeader(String(secondPaid.headers["payment-response"]))).toMatchObject({ success: true });
      expect(adapter.settle).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });

  it("keeps process-local settlement limiting disabled unless explicitly configured", async () => {
    const { app } = await makeApp();
    try {
      for (let index = 0; index < 31; index += 1) {
        const response = await app.inject({
          method: "POST",
          url: `${FEE_SPLIT_FACILITATOR_PREFIX}/settle`,
          payload: {},
        });
        expect(response.statusCode).toBe(400);
      }
    } finally {
      await app.close();
    }
  });

  it("rate-limits repeated failed public settlement attempts by source address", async () => {
    const adapter: FeeSplitSettlementAdapter = {
      simulate: vi.fn().mockResolvedValue(undefined),
      settle: vi.fn(async (call): Promise<SettleResponse> => ({
        success: false,
        transaction: "",
        network: call.network,
        payer: call.authorization.from,
        amount: call.quote.gross,
        errorReason: "splitter_simulation_failed",
      })),
    };
    const { app } = await makeApp(adapter, { maxFailures: 1, windowMs: 60_000 });
    try {
      const challenge = await app.inject({ method: "GET", url: LOCAL_FEE_SPLIT_RESOURCE_PATH });
      const { payload } = await makeClientPayload(String(challenge.headers["payment-required"]));
      const settleRequest = {
        x402Version: 2,
        paymentPayload: payload,
        paymentRequirements: payload.accepted,
      };
      const first = await app.inject({
        method: "POST",
        url: `${FEE_SPLIT_FACILITATOR_PREFIX}/settle`,
        payload: settleRequest,
      });
      const second = await app.inject({
        method: "POST",
        url: `${FEE_SPLIT_FACILITATOR_PREFIX}/settle`,
        payload: settleRequest,
      });

      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({ success: false });
      expect(second.statusCode).toBe(429);
      expect(second.json()).toEqual({ error: "x402_settle_rate_limited" });
      expect(adapter.settle).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it("supports standard supported/verify/settle and a paid v2 resource request", async () => {
    const { app, adapter } = await makeApp();
    try {
      const supported = await app.inject({ method: "GET", url: `${FEE_SPLIT_FACILITATOR_PREFIX}/supported` });
      expect(supported.statusCode).toBe(200);
      expect(supported.json()).toMatchObject({
        kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { assetTransferMethod: "netthouse-fee-split" } }],
        signers: { "eip155:*": [RELAYER_ACCOUNT.address] },
      });

      const challenge = await app.inject({ method: "GET", url: LOCAL_FEE_SPLIT_RESOURCE_PATH });
      const paymentHeader = String(challenge.headers["payment-required"]);
      const { httpClient, paymentRequired, payload } = await makeClientPayload(paymentHeader);
      expect(paymentRequired.x402Version).toBe(2);

      const requestBody = {
        x402Version: 2,
        paymentPayload: payload,
        paymentRequirements: payload.accepted,
      };
      const verify = await app.inject({
        method: "POST",
        url: `${FEE_SPLIT_FACILITATOR_PREFIX}/verify`,
        payload: requestBody,
      });
      expect(verify.statusCode).toBe(200);
      expect(verify.json()).toMatchObject({ isValid: true, payer: BUYER_ACCOUNT.address });

      const settle = await app.inject({
        method: "POST",
        url: `${FEE_SPLIT_FACILITATOR_PREFIX}/settle`,
        payload: requestBody,
      });
      expect(settle.statusCode).toBe(200);
      expect(settle.json()).toMatchObject({ success: true, transaction: TX_HASH, network: NETWORK });

      const signatureHeaders = httpClient.encodePaymentSignatureHeader(payload);
      const paid = await app.inject({
        method: "GET",
        url: LOCAL_FEE_SPLIT_RESOURCE_PATH,
        headers: signatureHeaders,
      });
      expect(paid.statusCode).toBe(200);
      expect(paid.headers["payment-response"]).toBeDefined();
      expect(decodePaymentResponseHeader(String(paid.headers["payment-response"]))).toMatchObject({
        success: true,
        transaction: TX_HASH,
      });
      expect(adapter.simulate).toHaveBeenCalled();
      expect(adapter.settle).toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("recovers an expired exact payment from its durable settlement without simulating or settling again", async () => {
    const adapter: FeeSplitSettlementAdapter = {
      simulate: vi.fn(),
      settle: vi.fn(),
      recover: vi.fn(async (): Promise<SettleResponse> => ({
        success: true,
        transaction: TX_HASH,
        network: NETWORK,
        payer: BUYER_ACCOUNT.address,
        amount: "50000",
      })),
    };
    let serverNow = NOW;
    const { app } = await makeApp(adapter, undefined, NOW + 3_600, () => serverNow);
    try {
      const challenge = await app.inject({ method: "GET", url: LOCAL_FEE_SPLIT_RESOURCE_PATH });
      const { httpClient, payload } = await makeClientPayload(String(challenge.headers["payment-required"]));
      serverNow = NOW + 3_600;
      const response = await app.inject({
        method: "GET",
        url: LOCAL_FEE_SPLIT_RESOURCE_PATH,
        headers: httpClient.encodePaymentSignatureHeader(payload),
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["payment-response"]).toBeDefined();
      expect(decodePaymentResponseHeader(String(response.headers["payment-response"]))).toMatchObject({
        success: true,
        transaction: TX_HASH,
      });
      expect(adapter.recover).toHaveBeenCalledTimes(2);
      expect(adapter.simulate).not.toHaveBeenCalled();
      expect(adapter.settle).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("reports a stored settlement inconsistency during verify before chain simulation", async () => {
    const adapter: FeeSplitSettlementAdapter = {
      simulate: vi.fn().mockRejectedValue(new FeeSplitSettlementStateInconsistentError()),
      settle: vi.fn(),
    };
    const { app } = await makeApp(adapter);
    try {
      const challenge = await app.inject({ method: "GET", url: LOCAL_FEE_SPLIT_RESOURCE_PATH });
      const { payload } = await makeClientPayload(String(challenge.headers["payment-required"]));
      const response = await app.inject({
        method: "POST",
        url: `${FEE_SPLIT_FACILITATOR_PREFIX}/verify`,
        payload: { x402Version: 2, paymentPayload: payload, paymentRequirements: payload.accepted },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ isValid: false, invalidReason: "settlement_state_inconsistent" });
      expect(adapter.simulate).toHaveBeenCalledOnce();
      expect(adapter.settle).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("rejects malformed standard facilitator request bodies", async () => {
    const { app } = await makeApp();
    try {
      const response = await app.inject({
        method: "POST",
        url: `${FEE_SPLIT_FACILITATOR_PREFIX}/verify`,
        payload: { x402Version: 1, paymentPayload: {}, paymentRequirements: {} },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "invalid_x402_v2_request" });
    } finally {
      await app.close();
    }
  });

  it("refuses non-Anvil network registration", async () => {
    const app = Fastify();
    const noOp = { scheme: "exact" } as never;
    await expect(registerLocalFeeSplitV2Routes(app, {
      network: "eip155:8453" as never,
      asset: ASSET,
      splitter: SPLITTER,
      serverHandler: noOp,
      facilitatorHandler: noOp,
    })).rejects.toThrow("restricted to Anvil chain 31337");
    await app.close();
  });
});
