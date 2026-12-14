import { describe, expect, it, vi } from "vitest";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import type { PaymentRequired, SettleResponse } from "@x402/core/types";
import {
  FEE_SPLIT_ASSET_TRANSFER_METHOD,
  USDC_EIP712_VERSION,
  createNetthouseX402V2Client,
  hashPolicy,
  hashResourceUrl,
  randomQuoteSalt,
  signFeeQuote,
} from "@netthouse/sdk/x402-v2";
import {
  ASSET,
  BUYER_ACCOUNT,
  FEE_RECIPIENT_ACCOUNT,
  NETWORK,
  NOW,
  QUOTE_ACCOUNT,
  SELLER_ACCOUNT,
  SPLITTER,
} from "./fixtures/x402-v2.js";

const RESOURCE_URL = "https://resource.example.test/api/data";
const TX_HASH = `0x${"d".repeat(64)}`;

async function makeChallenge(): Promise<PaymentRequired> {
  const envelope = await signFeeQuote({
    seller: SELLER_ACCOUNT.address,
    feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
    feeBps: 1_000,
    gross: "50000",
    token: ASSET,
    chainId: "31337",
    splitter: SPLITTER,
    resourceHash: hashResourceUrl(RESOURCE_URL),
    policyHash: hashPolicy("sdk-test-policy", 1),
    expiry: String(NOW + 60),
    salt: randomQuoteSalt(),
  }, QUOTE_ACCOUNT);

  return {
    x402Version: 2,
    resource: {
      url: RESOURCE_URL,
      description: "Test resource",
      mimeType: "application/json",
      serviceName: "Netthouse test",
      tags: [],
      iconUrl: "",
    },
    accepts: [{
      scheme: "exact",
      network: NETWORK,
      amount: "50000",
      asset: ASSET,
      payTo: SPLITTER,
      maxTimeoutSeconds: 60,
      extra: {
        assetTransferMethod: FEE_SPLIT_ASSET_TRANSFER_METHOD,
        name: "USD Coin",
        version: USDC_EIP712_VERSION,
        feeSplitQuote: envelope,
      },
    }],
  };
}

describe("NetthouseX402V2Client", () => {
  it("signs the v2 fee-split challenge and retries once with standard headers", async () => {
    const challenge = await makeChallenge();
    const settlement: SettleResponse = {
      success: true,
      transaction: TX_HASH,
      network: NETWORK,
      payer: BUYER_ACCOUNT.address,
      amount: "50000",
    };
    const requests: Request[] = [];
    const fetchStub = vi.fn(async (input: Request | URL | string, init?: RequestInit): Promise<Response> => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push(request);
      const body = await request.text();
      if (requests.length === 1) {
        expect(body).toBe(JSON.stringify({ query: "local" }));
        return new Response("", {
          status: 402,
          headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(challenge) },
        });
      }
      expect(body).toBe(JSON.stringify({ query: "local" }));
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader(settlement) },
      });
    });

    const client = createNetthouseX402V2Client({
      privateKey: `0x${"0".repeat(63)}2`,
      network: NETWORK,
      asset: ASSET,
      splitter: SPLITTER,
      feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
      assetDomainName: "USD Coin",
      quoteSigner: QUOTE_ACCOUNT.address,
      nowSeconds: () => NOW,
      fetch: fetchStub as typeof fetch,
    });
    const result = await client.fetch(RESOURCE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "local" }),
    });

    expect(fetchStub).toHaveBeenCalledTimes(2);
    expect(requests[0]?.headers.has("PAYMENT-SIGNATURE")).toBe(false);
    expect(requests[0]?.redirect).toBe("manual");
    expect(requests[1]?.redirect).toBe("manual");
    const signatureHeader = requests[1]?.headers.get("PAYMENT-SIGNATURE");
    expect(signatureHeader).toBeTruthy();
    const paymentPayload = decodePaymentSignatureHeader(String(signatureHeader));
    expect(paymentPayload).toMatchObject({
      x402Version: 2,
      accepted: { network: NETWORK, amount: "50000", payTo: SPLITTER },
    });
    expect(paymentPayload.payload.authorization).toMatchObject({
      from: BUYER_ACCOUNT.address,
      to: SPLITTER,
      value: "50000",
      nonce: expect.stringMatching(/^0x[a-f0-9]{64}$/i),
    });
    expect(result.paid).toBe(true);
    expect(result.settlement).toMatchObject({ success: true, transaction: TX_HASH });
    expect(requests[1]?.headers.has("PAYMENT-RESPONSE")).toBe(false);
  });

  it("retries settlement_pending with the exact same signed payment until the resource is delivered", async () => {
    const challenge = await makeChallenge();
    const pending: SettleResponse = {
      success: false,
      errorReason: "settlement_pending",
      transaction: TX_HASH,
      network: NETWORK,
      payer: BUYER_ACCOUNT.address,
      amount: "50000",
    };
    const completed: SettleResponse = {
      success: true,
      transaction: TX_HASH,
      network: NETWORK,
      payer: BUYER_ACCOUNT.address,
      amount: "50000",
    };
    const requests: Request[] = [];
    const fetchStub = vi.fn(async (input: Request | URL | string, init?: RequestInit): Promise<Response> => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push(request);
      if (requests.length === 1) {
        return new Response("", {
          status: 402,
          headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(challenge) },
        });
      }
      if (requests.length === 2) {
        return new Response("{}", {
          status: 402,
          headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader(pending) },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader(completed) },
      });
    });

    const client = createNetthouseX402V2Client({
      privateKey: `0x${"0".repeat(63)}2`,
      network: NETWORK,
      asset: ASSET,
      splitter: SPLITTER,
      feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
      assetDomainName: "USD Coin",
      quoteSigner: QUOTE_ACCOUNT.address,
      nowSeconds: () => NOW,
      fetch: fetchStub as typeof fetch,
      maxSettlementWaitMs: 100,
      settlementRetryIntervalMs: 1,
    });
    const result = await client.fetch(RESOURCE_URL);

    expect(fetchStub).toHaveBeenCalledTimes(3);
    expect(requests[1]?.headers.get("PAYMENT-SIGNATURE")).toBeTruthy();
    expect(requests[2]?.headers.get("PAYMENT-SIGNATURE")).toBe(requests[1]?.headers.get("PAYMENT-SIGNATURE"));
    expect(result.response.status).toBe(200);
    expect(result.paid).toBe(true);
    expect(result.settlement).toMatchObject({ success: true, transaction: TX_HASH });
  });

  it("fails closed if settlement recovery changes the transaction hash", async () => {
    const challenge = await makeChallenge();
    const pending: SettleResponse = {
      success: false,
      errorReason: "settlement_pending",
      transaction: TX_HASH,
      network: NETWORK,
      payer: BUYER_ACCOUNT.address,
      amount: "50000",
    };
    const conflicting: SettleResponse = {
      success: true,
      transaction: `0x${"e".repeat(64)}`,
      network: NETWORK,
      payer: BUYER_ACCOUNT.address,
      amount: "50000",
    };
    const requests: Request[] = [];
    const fetchStub = vi.fn(async (input: Request | URL | string, init?: RequestInit): Promise<Response> => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push(request);
      if (requests.length === 1) {
        return new Response("", {
          status: 402,
          headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(challenge) },
        });
      }
      return new Response("{}", {
        status: requests.length === 2 ? 402 : 200,
        headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader(requests.length === 2 ? pending : conflicting) },
      });
    });

    const client = createNetthouseX402V2Client({
      privateKey: `0x${"0".repeat(63)}2`,
      network: NETWORK,
      asset: ASSET,
      splitter: SPLITTER,
      feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
      assetDomainName: "USD Coin",
      quoteSigner: QUOTE_ACCOUNT.address,
      nowSeconds: () => NOW,
      fetch: fetchStub as typeof fetch,
      maxSettlementWaitMs: 100,
      settlementRetryIntervalMs: 1,
    });

    await expect(client.fetch(RESOURCE_URL)).rejects.toThrow("transaction changed");
    expect(fetchStub).toHaveBeenCalledTimes(3);
    expect(requests[2]?.headers.get("PAYMENT-SIGNATURE")).toBe(requests[1]?.headers.get("PAYMENT-SIGNATURE"));
  });

  it("returns an unpaid ordinary response without a second fetch", async () => {
    const fetchStub = vi.fn(async (): Promise<Response> => new Response("ok", { status: 200 }));
    const client = createNetthouseX402V2Client({
      privateKey: `0x${"0".repeat(63)}2`,
      network: NETWORK,
      asset: ASSET,
      splitter: SPLITTER,
      feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
      assetDomainName: "USD Coin",
      quoteSigner: QUOTE_ACCOUNT.address,
      fetch: fetchStub as typeof fetch,
    });
    const result = await client.fetch(RESOURCE_URL);
    expect(result.paid).toBe(false);
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it("refuses a copied challenge whose resource URL differs from the requested URL", async () => {
    const legitimateChallenge = await makeChallenge();
    const fetchStub = vi.fn(async (): Promise<Response> => new Response("", {
      status: 402,
      headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(legitimateChallenge) },
    }));
    const client = createNetthouseX402V2Client({
      privateKey: `0x${"0".repeat(63)}2`,
      network: NETWORK,
      asset: ASSET,
      splitter: SPLITTER,
      feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
      assetDomainName: "USD Coin",
      quoteSigner: QUOTE_ACCOUNT.address,
      nowSeconds: () => NOW,
      fetch: fetchStub as typeof fetch,
    });

    await expect(client.fetch("https://attacker.example.test/api/data")).rejects.toThrow(
      "challenge resource URL does not match",
    );
    expect(fetchStub).toHaveBeenCalledOnce();
  });

  it("does not follow an unpaid redirect before accepting a payment challenge", async () => {
    const requests: Request[] = [];
    const fetchStub = vi.fn(async (input: Request | URL | string, init?: RequestInit): Promise<Response> => {
      requests.push(input instanceof Request ? input : new Request(input, init));
      return new Response(null, { status: 302, headers: { location: "https://other.example.test/resource" } });
    });
    const client = createNetthouseX402V2Client({
      privateKey: `0x${"0".repeat(63)}2`,
      network: NETWORK,
      asset: ASSET,
      splitter: SPLITTER,
      feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
      assetDomainName: "USD Coin",
      quoteSigner: QUOTE_ACCOUNT.address,
      fetch: fetchStub as typeof fetch,
    });

    const result = await client.fetch(RESOURCE_URL);
    expect(result.paid).toBe(false);
    expect(fetchStub).toHaveBeenCalledOnce();
    expect(requests[0]?.redirect).toBe("manual");
  });
});
