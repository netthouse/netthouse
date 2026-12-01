import { createHash, randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { and, eq, gte } from "drizzle-orm";
import { exact } from "x402/schemes";
import type { PaymentRequirements } from "x402/types";
import {
  db,
  x402PaymentEvents,
  x402Payments,
  organizations,
  subscriptions,
} from "@netthouse/db";
import * as facilitator from "../facilitator/index.js";
import {
  getLegacyX402DisabledResponse,
  isLegacyX402SettlementEnabled,
} from "../lib/x402-settlement-guard.js";
import {
  claimX402Settlement,
  writeX402Event,
  type X402EventInput,
} from "../lib/x402-events.js";
import { getEffectiveSubscriptionTier } from "../lib/subscription-entitlement.js";

const USDC_ADDRESSES: Record<string, string> = {
  "base-sepolia": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  base: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
};
const SUPPORTED_NETWORKS = ["base-sepolia", "base"] as const;
type SupportedNetwork = (typeof SUPPORTED_NETWORKS)[number];
const rawNetwork = process.env.X402_NETWORK ?? "base-sepolia";
const NETWORK: SupportedNetwork = (SUPPORTED_NETWORKS as readonly string[]).includes(rawNetwork)
  ? (rawNetwork as SupportedNetwork)
  : "base-sepolia";
const SELLER_ADDRESS = process.env.X402_SELLER_ADDRESS as string;
const USDC_ADDRESS = process.env.X402_USDC_ADDRESS ?? USDC_ADDRESSES[NETWORK] ?? "";
const ATTEMPT_HEADER = "x-netthouse-attempt-id";
const ATTEMPT_TTL_MS = 10 * 60 * 1000;

if (!USDC_ADDRESS) throw new Error(`USDC address not found for network "${NETWORK}"`);
if (!SELLER_ADDRESS) throw new Error("X402_SELLER_ADDRESS must be set in .env");

export interface X402Config {
  amount: string;
  description: string;
  orgId?: string;
}

export interface X402PaymentContext {
  attemptId: string;
  orgId: string | null;
  requestId: string;
  network: string;
  resource: string;
  amount: string;
  txHash: string;
  fromAddress: string;
  payToAddress: string;
  paymentId?: string;
}

export function buildRequirements(resource: string, config: X402Config): PaymentRequirements {
  return {
    scheme: "exact",
    network: NETWORK,
    payTo: SELLER_ADDRESS,
    maxAmountRequired: config.amount,
    resource,
    description: config.description,
    mimeType: "application/json",
    maxTimeoutSeconds: 60,
    asset: USDC_ADDRESS,
    extra: { name: NETWORK === "base" ? "USD Coin" : "USDC", version: "2" },
  };
}

function eventResource(request: FastifyRequest): string {
  return (request.url.split("?")[0] || "/").slice(0, 500);
}

function normalizeAddress(value: string): string {
  if (!/^0x[a-f0-9]{40}$/i.test(value)) throw new TypeError("Invalid payment address");
  return value.toLowerCase();
}

function normalizeUint(value: string): string {
  const normalized = BigInt(value);
  if (normalized < 0n) throw new TypeError("Invalid payment integer");
  return normalized.toString();
}

function normalizeNonce(value: string): string {
  const raw = value.replace(/^0x/i, "").toLowerCase();
  if (!/^[a-f0-9]{1,64}$/.test(raw)) throw new TypeError("Invalid payment nonce");
  return raw.padStart(64, "0");
}

function fingerprintPaymentPayload(payload: unknown, requirements: PaymentRequirements): string {
  const authorization = (payload as {
    payload?: {
      authorization?: {
        from: string;
        to: string;
        value: string;
        validAfter: string;
        validBefore: string;
        nonce: string;
      };
    };
  })?.payload?.authorization;
  if (!authorization) throw new TypeError("Missing EVM payment authorization");

  return createHash("sha256")
    .update([
      requirements.network.toLowerCase(),
      normalizeAddress(requirements.asset),
      normalizeAddress(authorization.from),
      normalizeAddress(authorization.to),
      normalizeUint(authorization.value),
      normalizeUint(authorization.validAfter),
      normalizeUint(authorization.validBefore),
      normalizeNonce(authorization.nonce),
    ].join("\0"))
    .digest("hex");
}

async function resolveAttemptId(
  request: FastifyRequest,
  orgId: string | undefined,
  resource: string,
  amountRaw: string
): Promise<string> {
  const suppliedHeader = request.headers[ATTEMPT_HEADER];
  const supplied = Array.isArray(suppliedHeader) ? suppliedHeader[0] : suppliedHeader;
  if (!supplied || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(supplied) || !orgId) {
    return randomUUID();
  }

  try {
    const challenge = await db
      .select({ id: x402PaymentEvents.id })
      .from(x402PaymentEvents)
      .where(
        and(
          eq(x402PaymentEvents.orgId, orgId),
          eq(x402PaymentEvents.attemptId, supplied),
          eq(x402PaymentEvents.eventType, "x402.challenge_issued"),
          eq(x402PaymentEvents.resource, resource),
          eq(x402PaymentEvents.network, NETWORK),
          eq(x402PaymentEvents.amountRaw, amountRaw),
          gte(x402PaymentEvents.createdAt, new Date(Date.now() - ATTEMPT_TTL_MS))
        )
      )
      .limit(1);
    if (!challenge.length) return randomUUID();

    const used = await db
      .select({ id: x402PaymentEvents.id })
      .from(x402PaymentEvents)
      .where(
        and(
          eq(x402PaymentEvents.orgId, orgId),
          eq(x402PaymentEvents.attemptId, supplied),
          eq(x402PaymentEvents.eventType, "x402.payload_received")
        )
      )
      .limit(1);
    return used.length ? randomUUID() : supplied;
  } catch {
    return randomUUID();
  }
}

function eventBase(
  request: FastifyRequest,
  config: X402Config,
  attemptId: string,
  resource: string
): Omit<X402EventInput, "eventType"> {
  return {
    orgId: config.orgId ?? null,
    attemptId,
    requestId: request.id,
    network: NETWORK,
    resource,
    httpMethod: request.method,
    amountRaw: config.amount,
    payToAddress: SELLER_ADDRESS,
  };
}

export async function x402Middleware(
  request: FastifyRequest,
  reply: FastifyReply,
  config: X402Config
): Promise<boolean> {
  if (!isLegacyX402SettlementEnabled(NETWORK)) {
    reply.status(503).send(getLegacyX402DisabledResponse(NETWORK));
    return false;
  }

  if (config.orgId) {
    const org = await db
      .select({ isSuspended: organizations.isSuspended })
      .from(organizations)
      .where(eq(organizations.id, config.orgId))
      .limit(1);

    if (org.length > 0 && org[0]?.isSuspended) {
      reply.status(403).send({ error: "Organization suspended" });
      return false;
    }
  }

  if (!/^\d+$/.test(config.amount) || BigInt(config.amount) <= 0n) {
    request.log.error({ requestId: request.id }, "Invalid x402 amount configuration");
    reply.status(500).send({ error: "Payment configuration unavailable" });
    return false;
  }

  const resource = eventResource(request);
  const requirements = buildRequirements(request.url, config);
  const paymentHeader = request.headers["x-payment"] as string | undefined;

  if (!paymentHeader) {
    const attemptId = randomUUID();
    await writeX402Event({
      ...eventBase(request, config, attemptId, resource),
      eventType: "x402.challenge_issued",
      severity: "info",
      httpStatus: 402,
    });
    reply
      .status(402)
      .header("X-PAYMENT-REQUIREMENTS", JSON.stringify(requirements))
      .header("X-Netthouse-Attempt-Id", attemptId)
      .send({
        error: "Payment required",
        message: "Please provide X-PAYMENT header",
        requirements,
        attemptId,
      });
    return false;
  }

  const attemptId = await resolveAttemptId(request, config.orgId, resource, config.amount);
  const base = eventBase(request, config, attemptId, resource);
  await writeX402Event({ ...base, eventType: "x402.payload_received", severity: "info" });

  let payerAddress: string | null = null;
  try {
    const payload = exact.evm.decodePayment(paymentHeader);
    if (!payload?.payload) {
      await writeX402Event({
        ...base,
        eventType: "x402.payload_invalid",
        severity: "warning",
        safeErrorCode: "PAYLOAD_INVALID",
        httpStatus: 402,
      });
      reply.status(402).send({ error: "Invalid payment payload", code: "PAYLOAD_INVALID" });
      return false;
    }

    const paymentFingerprint = fingerprintPaymentPayload(payload, requirements);
    const evmPayload = payload.payload as {
      authorization: { from: string; to: string; value: string };
    };
    payerAddress = evmPayload.authorization.from;
    const payerBase = { ...base, payerAddress };

    let verification;
    try {
      verification = await facilitator.verify(payload, requirements);
    } catch {
      await writeX402Event({
        ...payerBase,
        eventType: "x402.verification_failed",
        severity: "warning",
        safeErrorCode: "FACILITATOR_VERIFY_UNAVAILABLE",
        httpStatus: 503,
      });
      reply.status(503).send({
        error: "Payment verification is temporarily unavailable",
        code: "FACILITATOR_VERIFY_UNAVAILABLE",
      });
      return false;
    }

    if (!verification.isValid) {
      await writeX402Event({
        ...payerBase,
        eventType: "x402.verification_failed",
        severity: "warning",
        safeErrorCode: "PAYMENT_NOT_VALID",
        httpStatus: 402,
      });
      reply.status(402).send({ error: "Invalid payment", code: "PAYMENT_NOT_VALID" });
      return false;
    }

    await writeX402Event({ ...payerBase, eventType: "x402.verified", severity: "success" });

    // Load the fee policy before on-chain settlement. A DB failure here must not happen after a charge.
    let feePercent = 10n;
    if (config.orgId) {
      try {
        const sub = await db
          .select({
            tier: subscriptions.tier,
            currentPeriodEnd: subscriptions.currentPeriodEnd,
          })
          .from(subscriptions)
          .where(eq(subscriptions.orgId, config.orgId))
          .limit(1);
        const tier = getEffectiveSubscriptionTier(
          sub[0]?.tier,
          sub[0]?.currentPeriodEnd,
        );
        if (tier === "pro") feePercent = 5n;
        else if (tier === "enterprise") feePercent = 2n;
      } catch {
        await writeX402Event({
          ...payerBase,
          eventType: "x402.fee_policy_unavailable",
          severity: "error",
          safeErrorCode: "FEE_POLICY_UNAVAILABLE",
          httpStatus: 503,
        });
        reply.status(503).send({ error: "Payment is temporarily unavailable", code: "FEE_POLICY_UNAVAILABLE" });
        return false;
      }
    }

    const claimResult = await claimX402Settlement(
      { ...payerBase, eventType: "x402.settlement_started", severity: "info" },
      paymentFingerprint
    );
    if (claimResult === "unavailable") {
      await writeX402Event({
        ...payerBase,
        eventType: "x402.settlement_claim_failed",
        severity: "critical",
        safeErrorCode: "SETTLEMENT_CLAIM_UNAVAILABLE",
        httpStatus: 503,
      });
      reply.status(503).send({ error: "Payment is temporarily unavailable", code: "SETTLEMENT_CLAIM_UNAVAILABLE" });
      return false;
    }
    if (claimResult === "duplicate") {
      await writeX402Event({
        ...payerBase,
        eventType: "x402.duplicate_payload",
        severity: "warning",
        safeErrorCode: "PAYMENT_PAYLOAD_ALREADY_USED",
        httpStatus: 409,
      });
      reply.status(409).send({ error: "Payment payload already processed or in progress", code: "PAYMENT_PAYLOAD_ALREADY_USED" });
      return false;
    }

    let settleResponse;
    try {
      settleResponse = await facilitator.settle(payload, requirements);
    } catch {
      await writeX402Event({
        ...payerBase,
        eventType: "x402.settlement_failed",
        severity: "critical",
        safeErrorCode: "SETTLEMENT_STATUS_UNKNOWN",
        httpStatus: 503,
      });
      reply.status(503).send({
        error: "Settlement status could not be confirmed. Check the transaction before retrying.",
        code: "SETTLEMENT_STATUS_UNKNOWN",
      });
      return false;
    }

    if (!settleResponse.success) {
      await writeX402Event({
        ...payerBase,
        eventType: "x402.settlement_failed",
        severity: "error",
        safeErrorCode: "SETTLEMENT_FAILED",
        httpStatus: 402,
      });
      reply.status(402).send({ error: "Settlement failed", code: "SETTLEMENT_FAILED" });
      return false;
    }

    const txHash = settleResponse.transaction ?? "";
    const totalAmount = BigInt(config.amount);
    const feeAmount = (totalAmount * feePercent) / 100n;
    const sellerAmount = totalAmount - feeAmount;
    let paymentId: string | undefined;

    if (txHash) {
      try {
        const [saved] = await db
          .insert(x402Payments)
          .values({
            orgId: config.orgId ?? null,
            txHash,
            fromAddress: payerAddress,
            toAddress: requirements.payTo,
            amount: config.amount,
            feeAmount: feeAmount.toString(),
            feeAddress: process.env.NETTHOUSE_FEE_ADDRESS ?? "",
            sellerAmount: sellerAmount.toString(),
            network: NETWORK,
            resource: requirements.resource,
            description: config.description,
          })
          .returning({ id: x402Payments.id });
        paymentId = saved?.id;
      } catch {
        // A duplicate callback/retry may refer to a payment already recorded.
        try {
          const [existing] = await db
            .select({ id: x402Payments.id, orgId: x402Payments.orgId })
            .from(x402Payments)
            .where(eq(x402Payments.txHash, txHash))
            .limit(1);
          if (existing && existing.orgId === (config.orgId ?? null)) paymentId = existing.id;
        } catch {
          // Keep serving the already-settled request; the event below will surface reconciliation.
        }
      }
    }

    if (!paymentId) {
      await writeX402Event({
        ...payerBase,
        eventType: "x402.recording_failed",
        severity: "critical",
        safeErrorCode: txHash ? "PAYMENT_RECORD_PERSIST_FAILED" : "SETTLEMENT_HASH_MISSING",
        txHash: txHash || null,
        metadata: { settlementSucceeded: true },
      });
    } else {
      await writeX402Event({
        ...payerBase,
        paymentId,
        eventType: "x402.settled",
        severity: "success",
        txHash,
        metadata: { feeRateBps: Number(feePercent * 100n) },
      });
    }

    const paymentContext: X402PaymentContext = {
      attemptId,
      orgId: config.orgId ?? null,
      requestId: request.id,
      network: NETWORK,
      resource,
      amount: config.amount,
      txHash,
      fromAddress: payerAddress,
      payToAddress: requirements.payTo,
      ...(paymentId ? { paymentId } : {}),
    };
    (request as FastifyRequest & { x402Payment?: X402PaymentContext }).x402Payment = paymentContext;
    return true;
  } catch {
    await writeX402Event({
      ...base,
      payerAddress,
      eventType: "x402.processing_failed",
      severity: "error",
      safeErrorCode: "PAYMENT_PROCESSING_FAILED",
      httpStatus: 503,
    });
    request.log.error({ requestId: request.id, attemptId }, "x402 payment processing failed");
    reply.status(503).send({ error: "Payment processing failed", code: "PAYMENT_PROCESSING_FAILED" });
    return false;
  }
}
