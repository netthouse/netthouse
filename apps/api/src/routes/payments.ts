import type { FastifyInstance } from "fastify";
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import {
  db,
  x402PaymentEvents,
  x402Payments,
} from "@netthouse/db";
import { requireOwnClerkOrg } from "../lib/auth.js";
import { writeX402Event } from "../lib/x402-events.js";
import { createPublicClient, http, type Hex } from "viem";
import { base, baseSepolia } from "viem/chains";

const TOKEN_ADDRESSES: Record<string, string> = {
  base: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  "base-sepolia": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
};
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_EXPORT_ROWS = 5000;

type PaymentQuery = {
  orgId?: string;
  from?: string;
  to?: string;
  network?: string;
  resource?: string;
  limit?: string;
  eventType?: string;
  cursor?: string;
};

function badRequest(message: string) {
  return { statusCode: 400, error: "Bad Request", message };
}

function requiredOrgId(query: PaymentQuery): string {
  if (!query.orgId) throw badRequest("orgId required");
  return query.orgId;
}

function parseDate(value: string | undefined, field: string): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest(`${field} must be a valid ISO date`);
  return date;
}

function parseLimit(value: string | undefined, fallback = DEFAULT_LIMIT, max = MAX_LIMIT): number {
  if (!value) return fallback;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw badRequest(`limit must be an integer between 1 and ${max}`);
  }
  return limit;
}

function whereParts(orgId: string, query: PaymentQuery) {
  const parts = [eq(x402Payments.orgId, orgId)];
  const from = parseDate(query.from, "from");
  const to = parseDate(query.to, "to");
  if (from) parts.push(gte(x402Payments.createdAt, from));
  if (to) parts.push(lt(x402Payments.createdAt, to));
  if (query.network) parts.push(eq(x402Payments.network, query.network));
  if (query.resource) parts.push(eq(x402Payments.resource, query.resource));
  return parts;
}

function formatRawUnits(rawValue: string | null | undefined, decimals = 6): string {
  if (!rawValue) return "0";
  const integerRaw = rawValue.includes(".") ? rawValue.slice(0, rawValue.indexOf(".")) : rawValue;
  const raw = BigInt(integerRaw || "0");
  const scale = 10n ** BigInt(decimals);
  const whole = raw / scale;
  const fraction = (raw % scale).toString().padStart(decimals, "0");
  return `${whole}.${fraction}`;
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function rpcConfig(network: string) {
  const configuredNetwork = process.env.X402_NETWORK === "base" ? "base" : "base-sepolia";
  if (network === "base") {
    const token = configuredNetwork === "base"
      ? process.env.X402_USDC_ADDRESS ?? TOKEN_ADDRESSES.base
      : TOKEN_ADDRESSES.base;
    if (!token) return null;
    return {
      chain: base,
      url: process.env.BASE_RPC_URL ?? "https://mainnet.base.org",
      token,
    };
  }
  if (network === "base-sepolia") {
    const token = configuredNetwork === "base-sepolia"
      ? process.env.X402_USDC_ADDRESS ?? TOKEN_ADDRESSES["base-sepolia"]
      : TOKEN_ADDRESSES["base-sepolia"];
    if (!token) return null;
    return {
      chain: baseSepolia,
      url: process.env.BASE_SEPOLIA_RPC_URL ?? "https://sepolia.base.org",
      token,
    };
  }
  return null;
}

function asAddressTopic(topic: string | undefined): string | null {
  if (!topic || topic.length < 40) return null;
  return `0x${topic.slice(-40)}`.toLowerCase();
}

export default async function paymentRoutes(fastify: FastifyInstance) {
  fastify.get<{ Querystring: PaymentQuery }>("/payments", async (request) => {
    const orgId = requiredOrgId(request.query);
    await requireOwnClerkOrg(request, orgId);
    const limit = parseLimit(request.query.limit);
    const parts = whereParts(orgId, request.query);

    const rows = await db
      .select({
        id: x402Payments.id,
        tx_hash: x402Payments.txHash,
        from_address: x402Payments.fromAddress,
        to_address: x402Payments.toAddress,
        amount: x402Payments.amount,
        fee_amount: x402Payments.feeAmount,
        seller_amount: x402Payments.sellerAmount,
        commission_paid: x402Payments.commissionPaid,
        commission_paid_tx_hash: x402Payments.commissionPaidTxHash,
        resource: x402Payments.resource,
        description: x402Payments.description,
        network: x402Payments.network,
        created_at: x402Payments.createdAt,
      })
      .from(x402Payments)
      .where(and(...parts))
      .orderBy(desc(x402Payments.createdAt), desc(x402Payments.id))
      .limit(limit);

    return { payments: rows, limit };
  });

  fastify.get<{ Querystring: PaymentQuery }>("/payments/summary", async (request) => {
    const orgId = requiredOrgId(request.query);
    await requireOwnClerkOrg(request, orgId);
    const now = new Date();
    const from = parseDate(request.query.from, "from") ?? new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const to = parseDate(request.query.to, "to") ?? now;
    const paymentParts = [eq(x402Payments.orgId, orgId), gte(x402Payments.createdAt, from), lt(x402Payments.createdAt, to)];
    if (request.query.network) paymentParts.push(eq(x402Payments.network, request.query.network));

    const byNetwork = await db
      .select({
        network: x402Payments.network,
        count: sql<number>`count(*)::int`,
        grossRaw: sql<string>`coalesce(sum(${x402Payments.amount}), 0)::text`,
        feeAccruedRaw: sql<string>`coalesce(sum(${x402Payments.feeAmount}), 0)::text`,
        estimatedSellerNetRaw: sql<string>`coalesce(sum(${x402Payments.sellerAmount}), 0)::text`,
      })
      .from(x402Payments)
      .where(and(...paymentParts))
      .groupBy(x402Payments.network);

    const eventParts = [eq(x402PaymentEvents.orgId, orgId), gte(x402PaymentEvents.createdAt, from), lt(x402PaymentEvents.createdAt, to)];
    if (request.query.network) eventParts.push(eq(x402PaymentEvents.network, request.query.network));
    const [eventCounts] = await db
      .select({
        challenges: sql<number>`count(*) filter (where ${x402PaymentEvents.eventType} = 'x402.challenge_issued')::int`,
        failureEvents: sql<number>`count(*) filter (where ${x402PaymentEvents.severity} in ('error', 'critical'))::int`,
        settlementFailures: sql<number>`count(*) filter (where ${x402PaymentEvents.eventType} = 'x402.settlement_failed')::int`,
        resourceFailures: sql<number>`count(*) filter (where ${x402PaymentEvents.eventType} = 'x402.resource_failed_after_payment')::int`,
        recordingFailures: sql<number>`count(*) filter (where ${x402PaymentEvents.eventType} = 'x402.recording_failed')::int`,
      })
      .from(x402PaymentEvents)
      .where(and(...eventParts));

    return {
      range: { from: from.toISOString(), to: to.toISOString() },
      byNetwork,
      events: eventCounts ?? { challenges: 0, failureEvents: 0, settlementFailures: 0, resourceFailures: 0, recordingFailures: 0 },
    };
  });

  fastify.get<{ Querystring: PaymentQuery }>("/payments/events", async (request) => {
    const orgId = requiredOrgId(request.query);
    await requireOwnClerkOrg(request, orgId);
    const limit = parseLimit(request.query.limit);
    const parts = [eq(x402PaymentEvents.orgId, orgId)];
    const from = parseDate(request.query.from, "from");
    const to = parseDate(request.query.to, "to");
    if (from) parts.push(gte(x402PaymentEvents.createdAt, from));
    if (to) parts.push(lt(x402PaymentEvents.createdAt, to));
    if (request.query.network) parts.push(eq(x402PaymentEvents.network, request.query.network));
    if (request.query.resource) parts.push(eq(x402PaymentEvents.resource, request.query.resource));
    if (request.query.eventType) parts.push(eq(x402PaymentEvents.eventType, request.query.eventType));

    const events = await db
      .select({
        id: x402PaymentEvents.id,
        payment_id: x402PaymentEvents.paymentId,
        attempt_id: x402PaymentEvents.attemptId,
        request_id: x402PaymentEvents.requestId,
        event_type: x402PaymentEvents.eventType,
        severity: x402PaymentEvents.severity,
        network: x402PaymentEvents.network,
        resource: x402PaymentEvents.resource,
        http_method: x402PaymentEvents.httpMethod,
        amount_raw: x402PaymentEvents.amountRaw,
        payer_address: x402PaymentEvents.payerAddress,
        pay_to_address: x402PaymentEvents.payToAddress,
        tx_hash: x402PaymentEvents.txHash,
        http_status: x402PaymentEvents.httpStatus,
        safe_error_code: x402PaymentEvents.safeErrorCode,
        metadata: x402PaymentEvents.metadata,
        created_at: x402PaymentEvents.createdAt,
      })
      .from(x402PaymentEvents)
      .where(and(...parts))
      .orderBy(desc(x402PaymentEvents.createdAt), desc(x402PaymentEvents.id))
      .limit(limit);

    return { events, limit };
  });

  fastify.get<{ Querystring: PaymentQuery }>("/payments/export.csv", async (request, reply) => {
    const orgId = requiredOrgId(request.query);
    await requireOwnClerkOrg(request, orgId);
    const rows = await db
      .select({
        txHash: x402Payments.txHash,
        createdAt: x402Payments.createdAt,
        network: x402Payments.network,
        fromAddress: x402Payments.fromAddress,
        toAddress: x402Payments.toAddress,
        amount: x402Payments.amount,
        feeAmount: x402Payments.feeAmount,
        sellerAmount: x402Payments.sellerAmount,
        commissionPaid: x402Payments.commissionPaid,
        resource: x402Payments.resource,
      })
      .from(x402Payments)
      .where(and(...whereParts(orgId, request.query)))
      .orderBy(desc(x402Payments.createdAt), desc(x402Payments.id))
      .limit(MAX_EXPORT_ROWS + 1);

    if (rows.length > MAX_EXPORT_ROWS) {
      return reply.status(413).send({ error: "Export is too large; narrow the date range." });
    }

    const headers = ["created_at_utc", "network", "asset", "payer", "pay_to", "gross_raw", "gross_usdc", "fee_accrued_raw", "fee_accrued_usdc", "estimated_seller_net_raw", "estimated_seller_net_usdc", "commission_paid", "resource", "tx_hash"];
    const body = [headers, ...rows.map((row) => [
      row.createdAt.toISOString(),
      row.network,
      "USDC",
      row.fromAddress,
      row.toAddress,
      String(row.amount),
      formatRawUnits(String(row.amount)),
      String(row.feeAmount ?? "0"),
      formatRawUnits(String(row.feeAmount ?? "0")),
      String(row.sellerAmount ?? "0"),
      formatRawUnits(String(row.sellerAmount ?? "0")),
      row.commissionPaid ? "true" : "false",
      row.resource,
      row.txHash,
    ])].map((record) => record.map(csvCell).join(",")).join("\r\n");

    return reply
      .type("text/csv; charset=utf-8")
      .header("Content-Disposition", 'attachment; filename="netthouse-x402-payments.csv"')
      .send(`\uFEFF${body}\r\n`);
  });

  fastify.post<{
    Params: { paymentId: string };
    Querystring: { orgId?: string };
  }>("/payments/:paymentId/reconcile", async (request, reply) => {
    const orgId = requiredOrgId(request.query);
    await requireOwnClerkOrg(request, orgId);
    const [payment] = await db
      .select({
        id: x402Payments.id,
        orgId: x402Payments.orgId,
        txHash: x402Payments.txHash,
        fromAddress: x402Payments.fromAddress,
        toAddress: x402Payments.toAddress,
        amount: x402Payments.amount,
        network: x402Payments.network,
        resource: x402Payments.resource,
        createdAt: x402Payments.createdAt,
      })
      .from(x402Payments)
      .where(and(eq(x402Payments.id, request.params.paymentId), eq(x402Payments.orgId, orgId)))
      .limit(1);

    if (!payment) return reply.status(404).send({ error: "Payment not found" });
    if (!/^0x[0-9a-fA-F]{64}$/.test(payment.txHash)) {
      return reply.status(400).send({ error: "Stored transaction hash is invalid" });
    }
    const amountText = String(payment.amount);
    if (!/^\d+(?:\.0+)?$/.test(amountText)) {
      return reply.status(409).send({ error: "Stored raw amount is not an integer", code: "INVALID_STORED_AMOUNT" });
    }
    const expectedAmount = BigInt(amountText.split(".")[0] ?? "0");
    if (expectedAmount <= 0n) {
      return reply.status(409).send({ error: "Stored raw amount is invalid", code: "INVALID_STORED_AMOUNT" });
    }

    const config = rpcConfig(payment.network);
    if (!config) return reply.status(400).send({ error: "Unsupported network for reconciliation" });
    const client = createPublicClient({ chain: config.chain, transport: http(config.url) });
    const baseEvent = {
      orgId,
      paymentId: payment.id,
      attemptId: payment.id,
      requestId: request.id,
      network: payment.network,
      resource: payment.resource.split("?")[0] ?? "",
      httpMethod: request.method,
      amountRaw: expectedAmount.toString(),
      payerAddress: payment.fromAddress,
      payToAddress: payment.toAddress,
      txHash: payment.txHash,
    };

    try {
      const receipt = await client.getTransactionReceipt({ hash: payment.txHash as Hex });
      const tokenAddress = config.token.toLowerCase();
      const payer = payment.fromAddress.toLowerCase();
      const payTo = payment.toAddress.toLowerCase();
      const transferFound = receipt.logs.some((log) => {
        if (log.address.toLowerCase() !== tokenAddress || log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC) return false;
        const from = asAddressTopic(log.topics[1] ?? undefined);
        const to = asAddressTopic(log.topics[2] ?? undefined);
        try {
          return from === payer && to === payTo && BigInt(log.data) === expectedAmount;
        } catch {
          return false;
        }
      });
      const verified = receipt.status === "success" && transferFound;
      const eventType = verified ? "x402.reconciliation_verified" : "x402.reconciliation_mismatch";
      await writeX402Event({
        ...baseEvent,
        eventType,
        severity: verified ? "success" : "critical",
        httpStatus: 200,
        metadata: {
          receiptStatus: receipt.status,
          blockNumber: receipt.blockNumber.toString(),
          transferFound,
          checkedAt: new Date().toISOString(),
        },
      });
      return {
        verified,
        paymentId: payment.id,
        txHash: payment.txHash,
        network: payment.network,
        receiptStatus: receipt.status,
        transferFound,
        blockNumber: receipt.blockNumber.toString(),
      };
    } catch {
      await writeX402Event({
        ...baseEvent,
        eventType: "x402.reconciliation_unavailable",
        severity: "error",
        safeErrorCode: "BASE_RPC_UNAVAILABLE",
        httpStatus: 502,
      });
      return reply.status(502).send({ error: "Base RPC is temporarily unavailable", code: "BASE_RPC_UNAVAILABLE" });
    }
  });
}
