import {
  parseUnits,
  type Address,
} from "viem";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import type { LocalAccount } from "viem/accounts";
import type {
  AssetAmount,
  Network,
  PaymentPayload,
  PaymentRequirements,
  Price,
  SchemeNetworkServer,
  SchemePaymentRequiredContext,
  SupportedKind,
} from "@x402/core/types";
import {
  FEE_SPLIT_ASSET_TRANSFER_METHOD,
  feeQuoteEnvelopeSchema,
  MAX_FEE_BPS,
  USDC_EIP712_VERSION,
  hashPolicy,
  hashResourceUrl,
  parseNetworkChainId,
  randomQuoteSalt,
  signFeeQuote,
  verifyFeeQuoteSignature,
  type FeeQuote,
  type FeeQuoteEnvelope,
} from "./fee-split-quote.js";

const RAW_UINT = /^(0|[1-9][0-9]{0,77})$/;

export interface FeeSplitPolicy {
  seller: Address;
  feeRecipient: Address;
  feeBps: number;
  policyId: string;
  policyVersion: number;
}

export interface FeeSplitServerOptions {
  network: Network;
  asset: Address;
  splitter: Address;
  assetDomainName: string;
  quoteSigner: LocalAccount;
  resolvePolicy(input: {
    resourceUrl: string;
    requirements: PaymentRequirements;
  }): Promise<FeeSplitPolicy> | FeeSplitPolicy;
  quoteLifetimeSeconds?: number;
  nowSeconds?: () => number;
  makeSalt?: () => `0x${string}`;
}

function parseAtomicAmount(value: string): string {
  if (!RAW_UINT.test(value) || BigInt(value) <= 0n) {
    throw new TypeError("Price must be a positive atomic token amount");
  }
  return value;
}

function parseDecimalAmount(value: string): string {
  const clean = value.trim().replace(/^\$/, "").replace(/\s+USDC$/i, "");
  if (!/^\d+(?:\.\d{1,6})?$/.test(clean)) {
    throw new TypeError("Fee-split server accepts USDC prices with at most six decimals");
  }
  return parseUnits(clean, 6).toString();
}

function feeQuoteForRequirement(
  requirement: PaymentRequirements,
  resourceUrl: string,
  policy: FeeSplitPolicy,
  options: FeeSplitServerOptions,
  now: number,
) : FeeQuote {
  if (
    !Number.isSafeInteger(policy.feeBps) ||
    policy.feeBps < 0 ||
    policy.feeBps > MAX_FEE_BPS
  ) {
    throw new TypeError("Fee policy exceeds the configured hard cap");
  }
  if (policy.seller.toLowerCase() === policy.feeRecipient.toLowerCase()) {
    throw new TypeError("Seller and fee recipient must be different addresses");
  }
  const lifetime = options.quoteLifetimeSeconds ?? 60;
  if (!Number.isSafeInteger(lifetime) || lifetime < 1 || lifetime > 300) {
    throw new TypeError("Invalid fee quote lifetime");
  }
  const expiry = now + Math.min(lifetime, requirement.maxTimeoutSeconds);
  if (!Number.isSafeInteger(expiry) || expiry <= now) {
    throw new TypeError("Invalid fee quote expiry");
  }

  return {
    seller: policy.seller,
    feeRecipient: policy.feeRecipient,
    feeBps: policy.feeBps,
    gross: parseAtomicAmount(requirement.amount),
    token: options.asset,
    chainId: String(parseNetworkChainId(options.network)),
    splitter: options.splitter,
    resourceHash: hashResourceUrl(resourceUrl),
    policyHash: hashPolicy(policy.policyId, policy.policyVersion),
    expiry: String(expiry),
    salt: (options.makeSalt ?? randomQuoteSalt)(),
  };
}

function paymentPayloadForChallengeContext(context: SchemePaymentRequiredContext): PaymentPayload | undefined {
  if (context.paymentPayload) return context.paymentPayload as PaymentPayload;
  const transport = context.transportContext as {
    request?: { paymentHeader?: unknown };
  } | undefined;
  const paymentHeader = transport?.request?.paymentHeader;
  if (typeof paymentHeader !== "string" || paymentHeader.length === 0) return undefined;
  try {
    return decodePaymentSignatureHeader(paymentHeader);
  } catch {
    return undefined;
  }
}

async function reusableQuoteForPayment(
  context: SchemePaymentRequiredContext,
  requirement: PaymentRequirements,
  resourceUrl: string,
  policy: FeeSplitPolicy,
  options: FeeSplitServerOptions,
): Promise<FeeQuoteEnvelope | undefined> {
  const payload = paymentPayloadForChallengeContext(context);
  const accepted = payload?.accepted;
  if (
      !accepted ||
      typeof accepted.scheme !== "string" ||
      typeof accepted.network !== "string" ||
      typeof accepted.amount !== "string" ||
      typeof accepted.asset !== "string" ||
      typeof accepted.payTo !== "string" ||
      !Number.isSafeInteger(accepted.maxTimeoutSeconds) ||
      accepted.scheme !== requirement.scheme ||
      accepted.network !== requirement.network ||
      accepted.amount !== requirement.amount ||
      accepted.asset.toLowerCase() !== requirement.asset.toLowerCase() ||
      accepted.payTo.toLowerCase() !== requirement.payTo.toLowerCase() ||
      accepted.maxTimeoutSeconds !== requirement.maxTimeoutSeconds ||
      accepted.extra?.assetTransferMethod !== FEE_SPLIT_ASSET_TRANSFER_METHOD ||
      accepted.extra?.name !== options.assetDomainName ||
      accepted.extra?.version !== USDC_EIP712_VERSION) {
    return undefined;
  }

  const parsedEnvelope = feeQuoteEnvelopeSchema.safeParse(accepted.extra.feeSplitQuote);
  if (!parsedEnvelope.success) return undefined;
  const envelope = parsedEnvelope.data;
  const quote = envelope.quote;
  if (
    quote.seller.toLowerCase() !== policy.seller.toLowerCase() ||
    quote.feeRecipient.toLowerCase() !== policy.feeRecipient.toLowerCase() ||
    quote.feeBps !== policy.feeBps ||
    quote.gross !== requirement.amount ||
    quote.token.toLowerCase() !== options.asset.toLowerCase() ||
    quote.chainId !== String(parseNetworkChainId(options.network)) ||
    quote.splitter.toLowerCase() !== options.splitter.toLowerCase() ||
    quote.resourceHash.toLowerCase() !== hashResourceUrl(resourceUrl).toLowerCase() ||
    quote.policyHash.toLowerCase() !== hashPolicy(policy.policyId, policy.policyVersion).toLowerCase() ||
    !(await verifyFeeQuoteSignature(envelope, options.quoteSigner.address))
  ) {
    return undefined;
  }
  // Preserve the exact signed quote, even if expired, only so the facilitator can
  // recover a matching durable settlement; it cannot authorize a fresh settlement.
  return envelope;
}

export function createFeeSplitServerHandler(
  options: FeeSplitServerOptions,
): SchemeNetworkServer {
  const networkChainId = parseNetworkChainId(options.network);

  return {
    scheme: "exact",
    defaultAssetTransferMethod: FEE_SPLIT_ASSET_TRANSFER_METHOD,
    paymentFlows: {
      [FEE_SPLIT_ASSET_TRANSFER_METHOD]: {
        supported: ["authorization"],
        default: "authorization",
      },
    },
    async parsePrice(price: Price, network: Network): Promise<AssetAmount> {
      if (network !== options.network) throw new TypeError("Unsupported fee-split network");
      if (typeof price === "object" && price !== null) {
        if (price.asset.toLowerCase() !== options.asset.toLowerCase()) {
          throw new TypeError("Only the configured USDC asset is supported");
        }
        return {
          amount: parseAtomicAmount(price.amount),
          asset: options.asset,
          ...(price.extra ? { extra: price.extra } : {}),
        };
      }
      const amount = parseDecimalAmount(String(price));
      return { amount: parseAtomicAmount(amount), asset: options.asset };
    },
    async enhancePaymentRequirements(
      requirements: PaymentRequirements,
      supportedKind: SupportedKind,
      _facilitatorExtensions: string[],
    ): Promise<PaymentRequirements> {
      if (
        supportedKind.x402Version !== 2 ||
        supportedKind.scheme !== "exact" ||
        supportedKind.network !== options.network ||
        requirements.network !== options.network ||
        requirements.asset.toLowerCase() !== options.asset.toLowerCase() ||
        requirements.payTo.toLowerCase() !== options.splitter.toLowerCase()
      ) {
        throw new TypeError("Fee-split payment requirements do not match configured policy");
      }
      parseAtomicAmount(requirements.amount);
      return {
        ...requirements,
        extra: {
          ...requirements.extra,
          assetTransferMethod: FEE_SPLIT_ASSET_TRANSFER_METHOD,
          name: options.assetDomainName,
          version: USDC_EIP712_VERSION,
        },
      };
    },
    async enrichPaymentRequiredResponse(context: SchemePaymentRequiredContext) {
      const now = options.nowSeconds?.() ?? Math.floor(Date.now() / 1000);
      return Promise.all(context.requirements.map(async (requirement) => {
        if (requirement.network !== options.network || requirement.scheme !== "exact") {
          return requirement;
        }
        if (
          requirement.asset.toLowerCase() !== options.asset.toLowerCase() ||
          requirement.payTo.toLowerCase() !== options.splitter.toLowerCase()
        ) {
          throw new TypeError("Cannot issue a fee quote for mismatched payment requirements");
        }
        const policy = await options.resolvePolicy({
          resourceUrl: context.resourceInfo.url,
          requirements: requirement,
        });
        const reusableEnvelope = await reusableQuoteForPayment(
          context,
          requirement,
          context.resourceInfo.url,
          policy,
          options,
        );
        if (reusableEnvelope) {
          return {
            ...requirement,
            extra: {
              ...requirement.extra,
              feeSplitQuote: reusableEnvelope,
            },
          };
        }
        const quote = feeQuoteForRequirement(
          requirement,
          context.resourceInfo.url,
          policy,
          options,
          now,
        );
        const envelope = await signFeeQuote(quote, options.quoteSigner);
        return {
          ...requirement,
          extra: {
            ...requirement.extra,
            feeSplitQuote: envelope,
          },
        };
      }));
    },
    getAssetDecimals(asset: string, network: Network): number | undefined {
      return asset.toLowerCase() === options.asset.toLowerCase() && network === options.network
        ? 6
        : undefined;
    },
    validateFacilitatorSupport(network: Network, supportedKind: SupportedKind): string | void {
      if (network !== options.network || supportedKind.x402Version !== 2) {
        return `Fee split only supports x402 v2 on ${options.network}`;
      }
      if (networkChainId !== parseNetworkChainId(network)) {
        return "Fee split network chain ID mismatch";
      }
    },
  };
}
