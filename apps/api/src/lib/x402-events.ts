import { db, x402PaymentEvents } from "@netthouse/db";

type EventSeverity = "info" | "warning" | "error" | "critical" | "success";

export interface X402EventInput {
  orgId?: string | null;
  paymentId?: string | null;
  attemptId: string;
  requestId?: string | null;
  eventType: string;
  severity?: EventSeverity;
  network: string;
  resource: string;
  httpMethod?: string;
  amountRaw?: string | null;
  payerAddress?: string | null;
  payToAddress?: string | null;
  txHash?: string | null;
  httpStatus?: number | null;
  safeErrorCode?: string | null;
  metadata?: Record<string, unknown>;
}

const SAFE_METADATA_KEYS = new Set([
  "settlementSucceeded",
  "feeRateBps",
  "receiptStatus",
  "blockNumber",
  "transferFound",
  "checkedAt",
]);

function sanitizeMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  if (!metadata) return safe;

  for (const [key, value] of Object.entries(metadata)) {
    if (!SAFE_METADATA_KEYS.has(key)) continue;
    if (typeof value === "boolean") safe[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) safe[key] = value;
    else if (typeof value === "string") safe[key] = value.slice(0, 128);
  }
  return safe;
}

/**
 * Appends a scrubbed x402 lifecycle event. Raw X-PAYMENT payloads, signatures,
 * auth headers and arbitrary provider error text must never be passed here.
 */
export async function writeX402Event(event: X402EventInput): Promise<boolean> {
  try {
    await db.insert(x402PaymentEvents).values({
      orgId: event.orgId ?? null,
      paymentId: event.paymentId ?? null,
      attemptId: event.attemptId,
      requestId: event.requestId ?? null,
      eventType: event.eventType,
      severity: event.severity ?? "info",
      network: event.network,
      resource: event.resource.slice(0, 500),
      httpMethod: (event.httpMethod ?? "GET").slice(0, 10),
      amountRaw: event.amountRaw ?? null,
      payerAddress: event.payerAddress?.slice(0, 42) ?? null,
      payToAddress: event.payToAddress?.slice(0, 42) ?? null,
      txHash: event.txHash?.slice(0, 66) ?? null,
      httpStatus: event.httpStatus ?? null,
      safeErrorCode: event.safeErrorCode && /^[A-Z0-9_]+$/.test(event.safeErrorCode)
        ? event.safeErrorCode.slice(0, 100)
        : null,
      metadata: sanitizeMetadata(event.metadata),
    });
    return true;
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code?: unknown }).code ?? "unknown").slice(0, 40)
        : "unknown";
    console.error("x402 event persistence failed", {
      eventType: event.eventType,
      requestId: event.requestId ?? null,
      attemptId: event.attemptId,
      orgId: event.orgId ?? null,
      code,
    });
    return false;
  }
}
