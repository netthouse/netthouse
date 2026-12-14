import {
  decodePaymentResponseHeader,
  x402HTTPClient,
} from "@x402/core/http";
import { x402Client } from "@x402/core/client";
import type {
  Network,
  PaymentPayload,
  PaymentRequired,
  PaymentRequirements,
  SchemeNetworkClient,
  SettleResponse,
} from "@x402/core/types";
import {
  hashTypedData,
  keccak256,
  recoverTypedDataAddress,
  toBytes,
  toHex,
  type Address,
  type Hex,
  type TypedData,
} from "viem";
import { privateKeyToAccount, type LocalAccount } from "viem/accounts";
import { z } from "zod";

export const FEE_SPLIT_ASSET_TRANSFER_METHOD = "netthouse-fee-split" as const;
export const FEE_QUOTE_DOMAIN_NAME = "Netthouse Fee Splitter" as const;
export const FEE_QUOTE_DOMAIN_VERSION = "1" as const;
export const USDC_EIP712_VERSION = "2" as const;
export const MAX_FEE_BPS = 1_000;

const HEX_32 = /^0x[a-f0-9]{64}$/i;
const ADDRESS = /^0x[a-f0-9]{40}$/i;
const RAW_UINT = /^(0|[1-9][0-9]{0,77})$/;
const SIGNATURE_65 = /^0x[a-f0-9]{130}$/i;

function canonicalResourceUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError("x402 challenge resource URL must be an absolute HTTP URL");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
    throw new TypeError("x402 challenge resource URL must be an absolute HTTP URL without credentials");
  }
  url.hash = "";
  return url.href;
}

export const feeQuoteSchema = z.object({
  seller: z.string().regex(ADDRESS),
  feeRecipient: z.string().regex(ADDRESS),
  feeBps: z.number().int().min(0).max(MAX_FEE_BPS),
  gross: z.string().regex(RAW_UINT),
  token: z.string().regex(ADDRESS),
  chainId: z.string().regex(/^[1-9][0-9]{0,19}$/),
  splitter: z.string().regex(ADDRESS),
  resourceHash: z.string().regex(HEX_32),
  policyHash: z.string().regex(HEX_32),
  expiry: z.string().regex(/^[1-9][0-9]{0,19}$/),
  salt: z.string().regex(HEX_32),
}).strict();

export const feeQuoteEnvelopeSchema = z.object({
  quote: feeQuoteSchema,
  quoteId: z.string().regex(HEX_32),
  quoteSignature: z.string().regex(SIGNATURE_65),
  quoteSigner: z.string().regex(ADDRESS),
}).strict();

export const receiveAuthorizationSchema = z.object({
  from: z.string().regex(ADDRESS),
  to: z.string().regex(ADDRESS),
  value: z.string().regex(RAW_UINT),
  validAfter: z.string().regex(RAW_UINT),
  validBefore: z.string().regex(RAW_UINT),
  nonce: z.string().regex(HEX_32),
}).strict();

export const feeSplitPayloadSchema = z.object({
  signature: z.string().regex(SIGNATURE_65),
  authorization: receiveAuthorizationSchema,
}).strict();

export type FeeQuote = z.infer<typeof feeQuoteSchema>;
export type FeeQuoteEnvelope = z.infer<typeof feeQuoteEnvelopeSchema>;
export type ReceiveAuthorization = z.infer<typeof receiveAuthorizationSchema>;
export type FeeSplitPayload = z.infer<typeof feeSplitPayloadSchema>;

export const FEE_QUOTE_TYPES = {
  FeeQuote: [
    { name: "seller", type: "address" },
    { name: "feeRecipient", type: "address" },
    { name: "feeBps", type: "uint16" },
    { name: "gross", type: "uint256" },
    { name: "token", type: "address" },
    { name: "chainId", type: "uint256" },
    { name: "splitter", type: "address" },
    { name: "resourceHash", type: "bytes32" },
    { name: "policyHash", type: "bytes32" },
    { name: "expiry", type: "uint64" },
    { name: "salt", type: "bytes32" },
  ],
} as const satisfies TypedData;

export const RECEIVE_WITH_AUTHORIZATION_TYPES = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const satisfies TypedData;

export function parseNetworkChainId(network: string): number {
  const match = /^eip155:([1-9][0-9]{0,19})$/.exec(network);
  if (!match?.[1]) throw new TypeError("Unsupported x402 v2 EVM network");
  const chainId = Number(match[1]);
  if (!Number.isSafeInteger(chainId) || chainId <= 0) {
    throw new TypeError("Unsupported x402 v2 EVM chain ID");
  }
  return chainId;
}

export function normalizeResourceUrl(value: string): string {
  const url = new URL(value);
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new TypeError("Invalid x402 resource URL");
  }
  return url.toString();
}

export function hashResourceUrl(resourceUrl: string): Hex {
  return keccak256(toBytes(normalizeResourceUrl(resourceUrl)));
}

export function hashPolicy(policyId: string, policyVersion: number): Hex {
  if (!policyId || policyId.length > 200 || !Number.isSafeInteger(policyVersion) || policyVersion < 1) {
    throw new TypeError("Invalid fee policy identity");
  }
  return keccak256(toBytes(`${policyId}:${policyVersion}`));
}

export function makeFeeQuoteDomain(chainId: number, splitter: string) {
  if (!ADDRESS.test(splitter)) throw new TypeError("Invalid fee splitter address");
  return {
    name: FEE_QUOTE_DOMAIN_NAME,
    version: FEE_QUOTE_DOMAIN_VERSION,
    chainId,
    verifyingContract: splitter as Address,
  } as const;
}

function quoteMessage(quote: FeeQuote) {
  return {
    seller: quote.seller as Address,
    feeRecipient: quote.feeRecipient as Address,
    feeBps: quote.feeBps,
    gross: BigInt(quote.gross),
    token: quote.token as Address,
    chainId: BigInt(quote.chainId),
    splitter: quote.splitter as Address,
    resourceHash: quote.resourceHash as Hex,
    policyHash: quote.policyHash as Hex,
    expiry: BigInt(quote.expiry),
    salt: quote.salt as Hex,
  };
}

export function hashFeeQuote(quote: FeeQuote): Hex {
  const parsed = feeQuoteSchema.parse(quote);
  return hashTypedData({
    domain: makeFeeQuoteDomain(Number(parsed.chainId), parsed.splitter),
    types: FEE_QUOTE_TYPES,
    primaryType: "FeeQuote",
    message: quoteMessage(parsed),
  });
}

export async function signFeeQuote(
  quote: FeeQuote,
  signer: LocalAccount,
): Promise<FeeQuoteEnvelope> {
  const parsed = feeQuoteSchema.parse(quote);
  const quoteId = hashFeeQuote(parsed);
  const quoteSignature = await signer.signTypedData({
    domain: makeFeeQuoteDomain(Number(parsed.chainId), parsed.splitter),
    types: FEE_QUOTE_TYPES,
    primaryType: "FeeQuote",
    message: quoteMessage(parsed),
  });
  return {
    quote: parsed,
    quoteId,
    quoteSignature,
    quoteSigner: signer.address,
  };
}

export async function verifyFeeQuoteSignature(
  envelope: FeeQuoteEnvelope,
  expectedSigner: string,
): Promise<boolean> {
  try {
    const parsed = feeQuoteEnvelopeSchema.parse(envelope);
    if (parsed.quoteSigner.toLowerCase() !== expectedSigner.toLowerCase()) return false;
    if (hashFeeQuote(parsed.quote).toLowerCase() !== parsed.quoteId.toLowerCase()) return false;
    const recovered = await recoverTypedDataAddress({
      domain: makeFeeQuoteDomain(Number(parsed.quote.chainId), parsed.quote.splitter),
      types: FEE_QUOTE_TYPES,
      primaryType: "FeeQuote",
      message: quoteMessage(parsed.quote),
      signature: parsed.quoteSignature as Hex,
    });
    return recovered.toLowerCase() === expectedSigner.toLowerCase();
  } catch {
    return false;
  }
}

export function makeAuthorizationNonce(quoteId: string): Hex {
  if (!HEX_32.test(quoteId)) throw new TypeError("Invalid fee quote ID");
  return quoteId as Hex;
}

export function randomQuoteSalt(): Hex {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export function isValidAddress(value: unknown): value is Address {
  return typeof value === "string" && ADDRESS.test(value);
}

export function isRawUint(value: unknown): value is string {
  return typeof value === "string" && RAW_UINT.test(value);
}

export function isHex32(value: unknown): value is Hex {
  return typeof value === "string" && HEX_32.test(value);
}

export function sameAddress(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

export interface FeeSplitClientOptions {
  network: Network;
  asset: Address;
  splitter: Address;
  feeRecipient: Address;
  assetDomainName: string;
  quoteSigner: Address;
  account: LocalAccount;
  nowSeconds?: () => number;
  authorizationTtlSeconds?: number;
}

function assertRequirements(
  x402Version: number,
  requirements: PaymentRequirements,
  options: FeeSplitClientOptions,
): void {
  if (
    x402Version !== 2 ||
    requirements.scheme !== "exact" ||
    requirements.network !== options.network ||
    requirements.asset.toLowerCase() !== options.asset.toLowerCase() ||
    requirements.payTo.toLowerCase() !== options.splitter.toLowerCase() ||
    requirements.extra?.assetTransferMethod !== FEE_SPLIT_ASSET_TRANSFER_METHOD ||
    requirements.extra?.name !== options.assetDomainName ||
    requirements.extra?.version !== USDC_EIP712_VERSION
  ) {
    throw new TypeError("Payment requirements are not for the configured Netthouse fee-split method");
  }
  if (!RAW_UINT.test(requirements.amount) || BigInt(requirements.amount) <= 0n) {
    throw new TypeError("Invalid x402 v2 payment amount");
  }
  if (!Number.isSafeInteger(requirements.maxTimeoutSeconds) || requirements.maxTimeoutSeconds < 1) {
    throw new TypeError("Invalid x402 v2 payment timeout");
  }
}

export function createFeeSplitClientHandler(
  options: FeeSplitClientOptions,
): SchemeNetworkClient {
  const chainId = parseNetworkChainId(options.network);
  const authorizationTtlSeconds = options.authorizationTtlSeconds ?? 60;
  if (
    !Number.isSafeInteger(authorizationTtlSeconds) ||
    authorizationTtlSeconds < 1 ||
    authorizationTtlSeconds > 300
  ) {
    throw new TypeError("Invalid ReceiveWithAuthorization lifetime");
  }

  return {
    scheme: "exact",
    async createPaymentPayload(x402Version, requirements) {
      assertRequirements(x402Version, requirements, options);
      const parsedEnvelope = feeQuoteEnvelopeSchema.safeParse(requirements.extra?.feeSplitQuote);
      if (!parsedEnvelope.success) throw new TypeError("Fee quote is missing or malformed");
      const envelope = parsedEnvelope.data;
      const quote = envelope.quote;
      const now = options.nowSeconds?.() ?? Math.floor(Date.now() / 1000);
      if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("Invalid clock value");

      if (
        !sameAddress(envelope.quoteSigner, options.quoteSigner) ||
        !(await verifyFeeQuoteSignature(envelope, options.quoteSigner)) ||
        !sameAddress(quote.token, options.asset) ||
        !sameAddress(quote.splitter, options.splitter) ||
        !sameAddress(quote.feeRecipient, options.feeRecipient) ||
        sameAddress(quote.seller, quote.feeRecipient) ||
        quote.chainId !== String(chainId) ||
        quote.gross !== requirements.amount ||
        quote.feeBps > MAX_FEE_BPS ||
        BigInt(quote.expiry) <= BigInt(now) ||
        BigInt(quote.expiry) - BigInt(now) > BigInt(Math.min(300, requirements.maxTimeoutSeconds))
      ) {
        throw new TypeError("Fee quote does not match the payment requirements or is expired");
      }

      const nowBigInt = BigInt(now);
      const validAfter = nowBigInt > 0n ? nowBigInt - 1n : 0n;
      const validBefore = [
        nowBigInt + BigInt(authorizationTtlSeconds),
        BigInt(quote.expiry),
        nowBigInt + BigInt(requirements.maxTimeoutSeconds),
      ].reduce((minimum, candidate) => candidate < minimum ? candidate : minimum);
      if (validBefore <= nowBigInt || validBefore <= validAfter) {
        throw new TypeError("Fee quote expires before a payment authorization can be signed");
      }

      const authorization: ReceiveAuthorization = {
        from: options.account.address,
        to: options.splitter,
        value: requirements.amount,
        validAfter: validAfter.toString(),
        validBefore: validBefore.toString(),
        nonce: makeAuthorizationNonce(envelope.quoteId),
      };
      const signature = await options.account.signTypedData({
        domain: {
          name: options.assetDomainName,
          version: USDC_EIP712_VERSION,
          chainId,
          verifyingContract: options.asset,
        },
        types: RECEIVE_WITH_AUTHORIZATION_TYPES,
        primaryType: "ReceiveWithAuthorization",
        message: {
          from: authorization.from as Address,
          to: authorization.to as Address,
          value: BigInt(authorization.value),
          validAfter: BigInt(authorization.validAfter),
          validBefore: BigInt(authorization.validBefore),
          nonce: authorization.nonce as Hex,
        },
      });

      return {
        x402Version: 2,
        payload: { signature, authorization },
      };
    },
  };
}

export interface NetthouseX402V2ClientOptions extends Omit<FeeSplitClientOptions, "account"> {
  privateKey: `0x${string}`;
  fetch?: typeof fetch;
  maxAmountPerPayment?: string;
  /** Maximum time to retry the identical signed payment after a durable settlement is pending. */
  maxSettlementWaitMs?: number;
  /** Initial retry delay; the client backs off up to 30 seconds between retries. */
  settlementRetryIntervalMs?: number;
}

export interface NetthouseX402V2FetchResult {
  response: Response;
  paid: boolean;
  paymentHeader?: string;
  settlement?: SettleResponse;
}

/**
 * HTTP client for the separate Netthouse fee-split x402 v2 flow.
 * The wrapper makes at most one unpaid challenge request and one paid request.
 */
export class NetthouseX402V2Client {
  readonly address: Address;
  private readonly httpClient: x402HTTPClient;
  private readonly fetchImpl: typeof fetch;
  private readonly maxSettlementWaitMs: number;
  private readonly settlementRetryIntervalMs: number;

  constructor(options: NetthouseX402V2ClientOptions) {
    const account = privateKeyToAccount(options.privateKey);
    this.address = account.address;
    this.fetchImpl = options.fetch ?? fetch;
    this.maxSettlementWaitMs = options.maxSettlementWaitMs ?? 60 * 60 * 1_000;
    this.settlementRetryIntervalMs = options.settlementRetryIntervalMs ?? 2_000;
    if (!Number.isSafeInteger(this.maxSettlementWaitMs) || this.maxSettlementWaitMs < 0 ||
      this.maxSettlementWaitMs > 60 * 60 * 1_000) {
      throw new TypeError("Invalid x402 settlement recovery timeout");
    }
    if (!Number.isSafeInteger(this.settlementRetryIntervalMs) || this.settlementRetryIntervalMs < 1 ||
      this.settlementRetryIntervalMs > 60_000) {
      throw new TypeError("Invalid x402 settlement retry interval");
    }

    const handler = createFeeSplitClientHandler({ ...options, account });
    const maxAmountPerPayment = options.maxAmountPerPayment ?? "1000000";
    if (!RAW_UINT.test(maxAmountPerPayment) || BigInt(maxAmountPerPayment) <= 0n) {
      throw new TypeError("Invalid SDK per-payment spending limit");
    }
    const client = x402Client.fromConfig({
      schemes: [{ network: options.network, client: handler }],
      spendControls: {
        allowedAssets: [{
          network: options.network,
          asset: options.asset,
          maxAmountPerPayment,
        }],
      },
    });
    this.httpClient = new x402HTTPClient(client);
  }

  async fetch(input: Request | URL | string, init?: RequestInit): Promise<NetthouseX402V2FetchResult> {
    const originalRequest = new Request(input, init);
    const initialRequest = new Request(originalRequest.clone(), { redirect: "manual" });
    const initialResponse = await this.fetchImpl(initialRequest);
    if (initialResponse.status !== 402) {
      return { response: initialResponse, paid: false };
    }

    const requiredHeader = initialResponse.headers.get("PAYMENT-REQUIRED");
    if (!requiredHeader) return { response: initialResponse, paid: false };

    const paymentRequired: PaymentRequired = this.httpClient.getPaymentRequiredResponse(
      (name) => initialResponse.headers.get(name),
    );
    const requestedUrl = canonicalResourceUrl(originalRequest.url);
    const responseUrl = canonicalResourceUrl(initialResponse.url || originalRequest.url);
    const challengeUrl = canonicalResourceUrl(paymentRequired.resource.url);
    if (responseUrl !== requestedUrl) {
      throw new TypeError("x402 payment challenge cannot be accepted after a redirect");
    }
    if (challengeUrl !== requestedUrl) {
      throw new TypeError("x402 challenge resource URL does not match the requested URL");
    }

    const paymentPayload: PaymentPayload = await this.httpClient.createPaymentPayload(paymentRequired);
    const paymentHeaders = this.httpClient.encodePaymentSignatureHeader(paymentPayload);
    const headers = new Headers(originalRequest.headers);
    for (const [name, value] of Object.entries(paymentHeaders)) headers.set(name, value);

    const makePaidRequest = () => new Request(originalRequest.clone(), { headers, redirect: "manual" });
    let response = await this.fetchImpl(makePaidRequest());
    let settlementHeader = response.headers.get("PAYMENT-RESPONSE");
    let settlement = settlementHeader ? decodePaymentResponseHeader(settlementHeader) : undefined;

    // Retry only a durable pending settlement with the exact same signed header. Never fetch
    // a fresh challenge or create another authorization while recovering a payment.
    if (this.maxSettlementWaitMs > 0 && response.status === 402 &&
      settlement?.success === false && settlement.errorReason === "settlement_pending" &&
      typeof settlement.transaction === "string" && /^0x[a-f0-9]{64}$/i.test(settlement.transaction)) {
      const recoveryTransaction = settlement.transaction;
      const deadline = Date.now() + this.maxSettlementWaitMs;
      let delayMs = this.settlementRetryIntervalMs;
      while (Date.now() < deadline) {
        await new Promise<void>((resolve) => setTimeout(resolve, Math.min(delayMs, Math.max(0, deadline - Date.now()))));
        if (Date.now() >= deadline) break;
        response = await this.fetchImpl(makePaidRequest());
        const nextSettlementHeader = response.headers.get("PAYMENT-RESPONSE");
        const nextSettlement = nextSettlementHeader ? decodePaymentResponseHeader(nextSettlementHeader) : undefined;
        if (!nextSettlement) break;
        if (nextSettlement.transaction !== recoveryTransaction) {
          throw new Error("x402 settlement transaction changed while recovering the same payment");
        }
        settlementHeader = nextSettlementHeader;
        settlement = nextSettlement;
        if (response.status !== 402 || settlement?.success !== false ||
          settlement.errorReason !== "settlement_pending" ||
          typeof settlement.transaction !== "string" || !/^0x[a-f0-9]{64}$/i.test(settlement.transaction)) {
          break;
        }
        delayMs = Math.min(delayMs * 2, 30_000);
      }
    }

    return {
      response,
      paid: settlement?.success === true,
      paymentHeader: paymentHeaders["PAYMENT-SIGNATURE"] ?? paymentHeaders["payment-signature"],
      ...(settlement ? { settlement } : {}),
    };
  }
}

export function createNetthouseX402V2Client(
  options: NetthouseX402V2ClientOptions,
): NetthouseX402V2Client {
  return new NetthouseX402V2Client(options);
}
