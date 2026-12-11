import {
  recoverTypedDataAddress,
  type Address,
  type Hex,
} from "viem";
import type {
  FacilitatorContext,
  Network,
  PaymentPayload,
  PaymentRequirements,
  SchemeNetworkFacilitator,
  SettleResponse,
  VerifyResponse,
} from "@x402/core/types";
import {
  FEE_SPLIT_ASSET_TRANSFER_METHOD,
  MAX_FEE_BPS,
  RECEIVE_WITH_AUTHORIZATION_TYPES,
  USDC_EIP712_VERSION,
  feeQuoteEnvelopeSchema,
  feeSplitPayloadSchema,
  hashFeeQuote,
  hashResourceUrl,
  parseNetworkChainId,
  sameAddress,
  verifyFeeQuoteSignature,
  type FeeQuoteEnvelope,
  type FeeSplitPayload,
} from "./fee-split-quote.js";
import { FeeSplitSettlementStateInconsistentError } from "./settlement-store.js";

export interface FeeSplitCall {
  network: Network;
  quote: FeeQuoteEnvelope["quote"];
  quoteId: Hex;
  quoteSignature: Hex;
  authorization: FeeSplitPayload["authorization"];
  buyerSignature: Hex;
}

export interface FeeSplitSettlementAdapter {
  simulate(call: FeeSplitCall): Promise<void>;
  settle(call: FeeSplitCall): Promise<SettleResponse>;
  /** Recover the exact payment only when a durable settlement record already exists. */
  recover?(call: FeeSplitCall): Promise<SettleResponse | undefined>;
}

export interface FeeSplitFacilitatorOptions {
  network: Network;
  asset: Address;
  splitter: Address;
  feeRecipient: Address;
  assetDomainName: string;
  quoteSigner: Address;
  relayerAddress: Address;
  adapter: FeeSplitSettlementAdapter;
  nowSeconds?: () => number;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, nested]) => `${JSON.stringify(key)}:${stableJson(nested)}`);
  return `{${entries.join(",")}}`;
}

function requirementsMatch(left: PaymentRequirements, right: PaymentRequirements): boolean {
  return (
    left.scheme === right.scheme &&
    left.network === right.network &&
    left.asset.toLowerCase() === right.asset.toLowerCase() &&
    left.amount === right.amount &&
    left.payTo.toLowerCase() === right.payTo.toLowerCase() &&
    left.maxTimeoutSeconds === right.maxTimeoutSeconds &&
    stableJson(left.extra) === stableJson(right.extra)
  );
}

function invalidResponse(reason: string): VerifyResponse {
  return { isValid: false, invalidReason: reason, invalidMessage: "Payment is invalid" };
}

export function createFeeSplitFacilitatorHandler(
  options: FeeSplitFacilitatorOptions,
): SchemeNetworkFacilitator {
  const expectedChainId = parseNetworkChainId(options.network);

  async function validate(
    paymentPayload: PaymentPayload,
    requirements: PaymentRequirements,
  ): Promise<{ call: FeeSplitCall; payer: Address; expired: boolean } | VerifyResponse> {
    if (
      paymentPayload.x402Version !== 2 ||
      requirements.scheme !== "exact" ||
      requirements.network !== options.network ||
      requirements.asset.toLowerCase() !== options.asset.toLowerCase() ||
      requirements.payTo.toLowerCase() !== options.splitter.toLowerCase() ||
      requirements.extra.assetTransferMethod !== FEE_SPLIT_ASSET_TRANSFER_METHOD ||
      requirements.extra.name !== options.assetDomainName ||
      requirements.extra.version !== USDC_EIP712_VERSION ||
      !paymentPayload.resource?.url ||
      !paymentPayload.accepted ||
      !requirementsMatch(paymentPayload.accepted, requirements)
    ) {
      return invalidResponse("payment_requirements_mismatch");
    }

    const envelopeResult = feeQuoteEnvelopeSchema.safeParse(requirements.extra.feeSplitQuote);
    const payloadResult = feeSplitPayloadSchema.safeParse(paymentPayload.payload);
    if (!envelopeResult.success || !payloadResult.success) {
      return invalidResponse("malformed_fee_split_payload");
    }
    const envelope = envelopeResult.data;
    const payload = payloadResult.data;
    const quote = envelope.quote;
    const authorization = payload.authorization;
    const now = options.nowSeconds?.() ?? Math.floor(Date.now() / 1000);

    let resourceHash: Hex;
    try {
      resourceHash = hashResourceUrl(paymentPayload.resource.url);
    } catch {
      return invalidResponse("invalid_resource_url");
    }

    const quoteExpired = BigInt(quote.expiry) <= BigInt(now);
    const authorizationExpired = BigInt(authorization.validBefore) <= BigInt(now);
    if (
      !sameAddress(envelope.quoteSigner, options.quoteSigner) ||
      !(await verifyFeeQuoteSignature(envelope, options.quoteSigner)) ||
      !sameAddress(quote.token, options.asset) ||
      !sameAddress(quote.splitter, options.splitter) ||
      !sameAddress(quote.feeRecipient, options.feeRecipient) ||
      sameAddress(quote.seller, quote.feeRecipient) ||
      quote.chainId !== String(expectedChainId) ||
      quote.gross !== requirements.amount ||
      quote.feeBps > MAX_FEE_BPS ||
      quote.resourceHash.toLowerCase() !== resourceHash.toLowerCase() ||
      envelope.quoteId.toLowerCase() !== hashFeeQuote(quote).toLowerCase() ||
      !sameAddress(authorization.to, options.splitter) ||
      authorization.value !== requirements.amount ||
      authorization.nonce.toLowerCase() !== envelope.quoteId.toLowerCase() ||
      BigInt(authorization.validBefore) <= BigInt(authorization.validAfter) ||
      BigInt(authorization.validAfter) >= BigInt(now) ||
      BigInt(authorization.validBefore) > BigInt(quote.expiry)
    ) {
      return invalidResponse("fee_quote_or_authorization_mismatch");
    }

    let recoveredPayer: Address;
    try {
      recoveredPayer = await recoverTypedDataAddress({
        domain: {
          name: options.assetDomainName,
          version: USDC_EIP712_VERSION,
          chainId: expectedChainId,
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
        signature: payload.signature as Hex,
      });
    } catch {
      return invalidResponse("buyer_signature_invalid");
    }
    if (!sameAddress(recoveredPayer, authorization.from)) {
      return invalidResponse("buyer_signature_invalid");
    }

    return {
      payer: authorization.from as Address,
      expired: quoteExpired || authorizationExpired,
      call: {
        network: options.network,
        quote,
        quoteId: envelope.quoteId as Hex,
        quoteSignature: envelope.quoteSignature as Hex,
        authorization,
        buyerSignature: payload.signature as Hex,
      },
    };
  }

  return {
    scheme: "exact",
    caipFamily: "eip155:*",
    getExtra(network: Network) {
      if (network !== options.network) return undefined;
      return { assetTransferMethod: FEE_SPLIT_ASSET_TRANSFER_METHOD };
    },
    getSigners(_network: string) {
      return [options.relayerAddress];
    },
    async verify(
      payload: PaymentPayload,
      requirements: PaymentRequirements,
      _context?: FacilitatorContext,
    ): Promise<VerifyResponse> {
      const result = await validate(payload, requirements);
      if ("isValid" in result) return result;
      if (result.expired) {
        try {
          const recovered = await options.adapter.recover?.(result.call);
          if (recovered) return { isValid: true, payer: result.payer };
        } catch {
          // Expired authorization is never newly simulated; only a durable prior settlement may recover.
        }
        return invalidResponse("fee_quote_or_authorization_mismatch");
      }
      try {
        await options.adapter.simulate(result.call);
      } catch (error) {
        if (error instanceof FeeSplitSettlementStateInconsistentError) {
          return invalidResponse("settlement_state_inconsistent");
        }
        return invalidResponse("splitter_simulation_failed");
      }
      return { isValid: true, payer: result.payer };
    },
    async settle(
      payload: PaymentPayload,
      requirements: PaymentRequirements,
      _context?: FacilitatorContext,
    ): Promise<SettleResponse> {
      const result = await validate(payload, requirements);
      if ("isValid" in result) {
        return {
          success: false,
          errorReason: result.invalidReason ?? "payment_invalid",
          errorMessage: "Payment is invalid",
          transaction: "",
          network: options.network,
        };
      }
      try {
        if (result.expired) {
          const recovered = await options.adapter.recover?.(result.call);
          if (recovered) {
            return {
              ...recovered,
              payer: recovered.payer ?? result.payer,
              network: recovered.network ?? options.network,
              amount: recovered.amount ?? requirements.amount,
            };
          }
          return {
            success: false,
            errorReason: "fee_quote_or_authorization_mismatch",
            errorMessage: "Payment is invalid",
            transaction: "",
            network: options.network,
            payer: result.payer,
          };
        }
        // The adapter must check/reconcile a previously submitted tx before simulation;
        // once mined, the buyer authorization is consumed and a fresh simulation reverts.
        const settled = await options.adapter.settle(result.call);
        return {
          ...settled,
          payer: settled.payer ?? result.payer,
          network: settled.network ?? options.network,
          amount: settled.amount ?? requirements.amount,
        };
      } catch {
        return {
          success: false,
          errorReason: "settlement_status_unknown",
          errorMessage: "Settlement status could not be confirmed; do not sign a new payment",
          transaction: "",
          network: options.network,
          payer: result.payer,
        };
      }
    },
  };
}
