import type { FastifyInstance } from "fastify";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db, x402CommissionSettlements, x402Payments } from "@netthouse/db";
import { requireOwnClerkOrg } from "../lib/auth.js";
import { verifyBaseUsdcCommissionTransfer } from "../lib/commission-verification.js";

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const HASH_RE = /^0x[a-fA-F0-9]{64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_COMMISSION_ROWS = 100;

const markPaidSchema = z.object({
  orgId: z.string().uuid(),
  sellerAddress: z.string().regex(ADDRESS_RE),
  paymentTxHash: z.string().regex(HASH_RE),
  paymentIds: z.array(z.string().uuid()).min(1).max(MAX_COMMISSION_ROWS),
}).refine((value) => new Set(value.paymentIds).size === value.paymentIds.length, {
  message: "paymentIds must be unique",
});

function parseRawAmount(value: unknown): bigint | null {
  const text = String(value ?? "");
  if (!/^\d+(?:\.0+)?$/.test(text)) return null;
  try {
    return BigInt(text.split(".")[0] ?? "0");
  } catch {
    return null;
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

function sameAddress(left: string | null | undefined, right: string): boolean {
  return Boolean(left) && left!.toLowerCase() === right.toLowerCase();
}

export default async function commissionRoutes(fastify: FastifyInstance) {
  fastify.get<{
    Params: { sellerAddress: string };
    Querystring: { orgId?: string };
  }>("/commission/:sellerAddress", async (request, reply) => {
    const { sellerAddress } = request.params;
    const { orgId } = request.query;
    if (!ADDRESS_RE.test(sellerAddress) || !orgId || !UUID_RE.test(orgId)) {
      return reply.status(400).send({ error: "Valid sellerAddress and orgId are required" });
    }

    await requireOwnClerkOrg(request, orgId);

    const rows = await db
      .select({
        id: x402Payments.id,
        tx_hash: x402Payments.txHash,
        from_address: x402Payments.fromAddress,
        amount: x402Payments.amount,
        fee_amount: x402Payments.feeAmount,
        fee_address: x402Payments.feeAddress,
        resource: x402Payments.resource,
        created_at: x402Payments.createdAt,
      })
      .from(x402Payments)
      .where(
        and(
          eq(x402Payments.orgId, orgId),
          sql`LOWER(${x402Payments.toAddress}) = ${sellerAddress.toLowerCase()}`,
          eq(x402Payments.network, "base"),
          eq(x402Payments.commissionPaid, false)
        )
      )
      .orderBy(desc(x402Payments.createdAt))
      .limit(MAX_COMMISSION_ROWS);

    let totalUnpaid = 0n;
    for (const row of rows) {
      const raw = parseRawAmount(row.fee_amount);
      if (raw === null) {
        return reply.status(409).send({ error: "Stored commission amount is invalid", code: "INVALID_STORED_AMOUNT" });
      }
      totalUnpaid += raw;
    }

    const feeAddresses = [...new Set(rows.map((row) => row.fee_address?.toLowerCase()).filter(Boolean))];
    if (feeAddresses.length > 1) {
      return reply.status(409).send({ error: "Unpaid commissions use different fee addresses", code: "MIXED_FEE_ADDRESSES" });
    }

    return {
      orgId,
      sellerAddress,
      feeAddress: feeAddresses[0] ?? null,
      totalUnpaid: totalUnpaid.toString(),
      count: rows.length,
      transactions: rows.map(({ fee_address: _feeAddress, ...row }) => row),
    };
  });

  fastify.post("/commission/mark-paid", async (request, reply) => {
    const parsed = markPaidSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid commission payment request", details: parsed.error.issues });
    }

    const { orgId, sellerAddress, paymentTxHash, paymentIds } = parsed.data;
    await requireOwnClerkOrg(request, orgId);
    const normalizedHash = paymentTxHash.toLowerCase();
    const normalizedSeller = sellerAddress.toLowerCase();

    const [existing] = await db
      .select()
      .from(x402CommissionSettlements)
      .where(eq(x402CommissionSettlements.txHash, normalizedHash))
      .limit(1);

    if (existing) {
      if (existing.orgId === orgId && sameAddress(existing.sellerAddress, normalizedSeller)) {
        return { updated: existing.paymentIds.length, alreadyRecorded: true };
      }
      return reply.status(409).send({ error: "Transaction hash has already been recorded", code: "TX_HASH_REPLAY" });
    }

    const rows = await db
      .select({
        id: x402Payments.id,
        txHash: x402Payments.txHash,
        toAddress: x402Payments.toAddress,
        network: x402Payments.network,
        feeAmount: x402Payments.feeAmount,
        feeAddress: x402Payments.feeAddress,
      })
      .from(x402Payments)
      .where(
        and(
          eq(x402Payments.orgId, orgId),
          inArray(x402Payments.id, paymentIds),
          sql`LOWER(${x402Payments.toAddress}) = ${normalizedSeller}`,
          eq(x402Payments.network, "base"),
          eq(x402Payments.commissionPaid, false)
        )
      );

    if (rows.length !== paymentIds.length) {
      return reply.status(409).send({ error: "Commission rows are missing, paid, or outside this organization", code: "COMMISSION_SET_CHANGED" });
    }

    let expectedAmount = 0n;
    for (const row of rows) {
      const raw = parseRawAmount(row.feeAmount);
      if (raw === null) {
        return reply.status(409).send({ error: "Stored commission amount is invalid", code: "INVALID_STORED_AMOUNT" });
      }
      expectedAmount += raw;
    }
    if (expectedAmount <= 0n) {
      return reply.status(409).send({ error: "No positive unpaid commission amount found", code: "NO_COMMISSION_DUE" });
    }

    const feeAddresses = [...new Set(rows.map((row) => row.feeAddress?.toLowerCase()).filter(Boolean))];
    if (feeAddresses.length !== 1 || !ADDRESS_RE.test(feeAddresses[0] ?? "")) {
      return reply.status(409).send({ error: "Fee recipient is missing or inconsistent", code: "INVALID_FEE_ADDRESS" });
    }
    const feeAddress = feeAddresses[0]!;

    let verification;
    try {
      verification = await verifyBaseUsdcCommissionTransfer({
        txHash: normalizedHash,
        sellerAddress: normalizedSeller,
        feeAddress,
        amountRaw: expectedAmount,
      });
    } catch {
      request.log.error({ requestId: request.id }, "Base commission transfer verification unavailable");
      return reply.status(502).send({ error: "Base verification is temporarily unavailable", code: "BASE_RPC_UNAVAILABLE" });
    }

    if (!verification.verified) {
      return reply.status(409).send({
        error: "Commission transfer was not verified on Base",
        code: verification.reason,
      });
    }

    const now = new Date();
    const verifiedPaymentIds = rows.map((row) => row.id);
    try {
      const updatedRows = await db.transaction(async (tx) => {
        await tx.insert(x402CommissionSettlements).values({
          txHash: normalizedHash,
          orgId,
          sellerAddress: normalizedSeller,
          feeAddress,
          amountRaw: expectedAmount.toString(),
          paymentIds: verifiedPaymentIds,
        });

        const updated = await tx
          .update(x402Payments)
          .set({
            commissionPaid: true,
            commissionPaidAt: now,
            commissionPaidTxHash: normalizedHash,
          })
          .where(
            and(
              eq(x402Payments.orgId, orgId),
              inArray(x402Payments.id, verifiedPaymentIds),
              sql`LOWER(${x402Payments.toAddress}) = ${normalizedSeller}`,
              eq(x402Payments.network, "base"),
              eq(x402Payments.commissionPaid, false)
            )
          )
          .returning({ id: x402Payments.id, txHash: x402Payments.txHash });

        if (updated.length !== verifiedPaymentIds.length) {
          throw new Error("COMMISSION_SET_CHANGED");
        }
        return updated;
      });

      return { updated: updatedRows.length, txHashes: updatedRows.map((row) => row.txHash), alreadyRecorded: false };
    } catch (error) {
      if (error instanceof Error && error.message === "COMMISSION_SET_CHANGED") {
        return reply.status(409).send({ error: "Commission rows changed during confirmation", code: "COMMISSION_SET_CHANGED" });
      }
      if (isUniqueViolation(error)) {
        const [racedSettlement] = await db
          .select()
          .from(x402CommissionSettlements)
          .where(eq(x402CommissionSettlements.txHash, normalizedHash))
          .limit(1);
        if (racedSettlement && racedSettlement.orgId === orgId && sameAddress(racedSettlement.sellerAddress, normalizedSeller)) {
          return { updated: racedSettlement.paymentIds.length, alreadyRecorded: true };
        }
        return reply.status(409).send({ error: "Transaction hash has already been recorded", code: "TX_HASH_REPLAY" });
      }
      request.log.error({ requestId: request.id }, "Commission confirmation persistence failed");
      return reply.status(503).send({ error: "Verified commission transfer could not be recorded; retry recording this same transaction hash", code: "COMMISSION_RECORDING_FAILED" });
    }
  });
}
