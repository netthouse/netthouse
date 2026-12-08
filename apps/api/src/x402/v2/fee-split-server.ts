import {
  parseUnits,
  type Address,
} from "viem";
import type { LocalAccount } from "viem/accounts";
import type {
  AssetAmount,
  Network,
  PaymentRequirements,
  Price,
  SchemeNetworkServer,
  SchemePaymentRequiredContext,
  SupportedKind,
} from "@x402/core/types";
import {
  FEE_SPLIT_ASSET_TRANSFER_METHOD,
  MAX_FEE_BPS,
  USDC_EIP712_VERSION,
  hashPolicy,
  hashResourceUrl,
  parseNetworkChainId,
  randomQuoteSalt,
  signFeeQuote,
  type FeeQuote,
  type FeeQuoteEnvelope,
} from "./fee-split-quote.js";

const RAW_UINT = /^(0|[1-9][0-9]{0,77})$/;

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, nested]) => `${JSON.stringify(key)}:${stableJson(nested)}`);
  return `{${entries.join(",")}}`;
}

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

export function createFeeSplitServerHandler(
  options: FeeSplitServerOptions,
): SchemeNetworkServer {
  const networkChainId = parseNetworkChainId(options.network);
  const quoteCache = new Map<string, Promise<FeeQuoteEnvelope>>();
  const maxCachedQuotes = 256;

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
        const requirementExtra = { ...(requirement.extra ?? {}) };
        delete requirementExtra.feeSplitQuote;
        const cacheKey = stableJson({
          resourceUrl: context.resourceInfo.url,
          scheme: requirement.scheme,
          network: requirement.network,
          asset: requirement.asset.toLowerCase(),
          amount: requirement.amount,
          payTo: requirement.payTo.toLowerCase(),
          maxTimeoutSeconds: requirement.maxTimeoutSeconds,
          extra: requirementExtra,
          policy: {
            seller: policy.seller.toLowerCase(),
            feeRecipient: policy.feeRecipient.toLowerCase(),
            feeBps: policy.feeBps,
            policyId: policy.policyId,
            policyVersion: policy.policyVersion,
          },
        });

        let envelope: FeeQuoteEnvelope | undefined;
        const cached = quoteCache.get(cacheKey);
        if (cached) {
          const cachedEnvelope = await cached;
          if (BigInt(cachedEnvelope.quote.expiry) > BigInt(now)) {
            envelope = cachedEnvelope;
          } else {
            quoteCache.delete(cacheKey);
          }
        }
        if (!envelope) {
          if (quoteCache.size >= maxCachedQuotes) {
            const oldestKey = quoteCache.keys().next().value;
            if (oldestKey !== undefined) quoteCache.delete(oldestKey);
          }
          const quote = feeQuoteForRequirement(
            requirement,
            context.resourceInfo.url,
            policy,
            options,
            now,
          );
          const quotePromise = signFeeQuote(quote, options.quoteSigner);
          quoteCache.set(cacheKey, quotePromise);
          try {
            envelope = await quotePromise;
          } catch (error) {
            if (quoteCache.get(cacheKey) === quotePromise) quoteCache.delete(cacheKey);
            throw error;
          }
        }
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
