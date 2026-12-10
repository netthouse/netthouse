import { createHash, randomUUID } from "node:crypto";
import type { Hex } from "viem";
import type { SettleResponse } from "@x402/core/types";
import type { FeeSplitCall } from "./fee-split-facilitator.js";

export type FeeSplitLedgerStatus = "reserved" | "prepared" | "submitted" | "confirmed" | "failed" | "unknown";
export type FeeSplitTerminalStatus = "confirmed" | "failed";

export class FeeSplitSettlementStateInconsistentError extends Error {
  constructor() {
    super("Fee-split settlement state is inconsistent");
    this.name = "FeeSplitSettlementStateInconsistentError";
  }
}

export interface FeeSplitTransactionPlan {
  chainId: number;
  relayerAddress: string;
  nonce: number;
  to: string;
  value: string;
  dataHash: Hex;
  gas: string;
  type: "legacy" | "eip2930" | "eip1559";
  gasPrice?: string;
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
  l1FeeReserveWei?: string;
  operatorFeeReserveWei?: string;
  totalFeeReserveWei?: string;
}

export interface FeeSplitActualFeeBreakdown {
  l2FeeWei: string;
  l1FeeWei: string;
  operatorFeeWei: string;
  totalFeeWei: string;
}

export type FeeSplitPrepareResult =
  | { kind: "prepared" | "existing"; record: FeeSplitSettlementRecord }
  | { kind: "relayer_busy" | "legacy" | "unavailable" | "budget_exceeded" };

export interface FeeSplitSettlementSnapshot {
  network: string;
  quoteId: Hex;
  payer: string;
  seller: string;
  feeRecipient: string;
  token: string;
  splitter: string;
  gross: string;
  feeBps: number;
  resourceHash: Hex;
  policyHash: Hex;
}

export interface FeeSplitSettlementRecord {
  id: string;
  fingerprint: string;
  requestHash: string;
  status: FeeSplitLedgerStatus;
  snapshot: FeeSplitSettlementSnapshot;
  outboxVersion?: 1;
  transaction?: Hex;
  transactionPlan?: FeeSplitTransactionPlan;
  totalFeeReserveWei?: string;
  actualFeeBreakdown?: FeeSplitActualFeeBreakdown;
  encryptedSignedTransaction?: string;
  receiptBlockNumber?: string;
  receiptBlockHash?: Hex;
  result?: SettleResponse;
  createdAt: string;
  updatedAt: string;
}

export type FeeSplitReservationResult =
  | { kind: "reserved"; record: FeeSplitSettlementRecord; reservationToken: string }
  | { kind: "existing"; record: FeeSplitSettlementRecord }
  | { kind: "conflict" }
  | { kind: "budget_exceeded" }
  | { kind: "unavailable" };

export interface FeeSplitSettlementStore {
  reserve(call: FeeSplitCall): Promise<FeeSplitReservationResult>;
  get(fingerprint: string): Promise<FeeSplitSettlementRecord | null>;
  listReconciliationCandidates(limit: number): Promise<FeeSplitSettlementRecord[]>;
  touchPending(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    reconciliationLeaseOwnerToken?: string;
  }): Promise<boolean>;
  touchTerminalAudit(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    receiptBlockNumber: string;
    receiptBlockHash: Hex;
    reconciliationLeaseOwnerToken?: string;
  }): Promise<boolean>;
  markTerminalReviewRequired(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    receiptBlockNumber: string;
    receiptBlockHash: Hex;
    reconciliationLeaseOwnerToken?: string;
  }): Promise<boolean>;
  markPrepared(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    transactionPlan: FeeSplitTransactionPlan;
    encryptedSignedTransaction: string;
  }): Promise<FeeSplitPrepareResult>;
  markSubmitted(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    reconciliationLeaseOwnerToken?: string;
  }): Promise<boolean>;
  markNonceConflict(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    result: SettleResponse;
    reconciliationLeaseOwnerToken?: string;
  }): Promise<boolean>;
  markPreparationFailed(input: {
    fingerprint: string;
    requestHash: string;
    result: SettleResponse;
  }): Promise<boolean>;
  markSimulationFailed(input: {
    fingerprint: string;
    requestHash: string;
    reservationToken: string;
    result: SettleResponse;
  }): Promise<boolean>;
  markSubmissionUnknown(input: {
    fingerprint: string;
    requestHash: string;
    reservationToken: string;
    result: SettleResponse;
  }): Promise<boolean>;
  finalize(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    receiptBlockNumber?: string;
    receiptBlockHash?: Hex;
    actualFeeBreakdown?: FeeSplitActualFeeBreakdown;
    status: FeeSplitTerminalStatus;
    result: SettleResponse;
    reconciliationLeaseOwnerToken?: string;
  }): Promise<boolean>;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, nested]) => `${JSON.stringify(key)}:${stableJson(nested)}`)
    .join(",")}}`;
}

export function feeSplitFingerprint(call: FeeSplitCall): string {
  return createHash("sha256")
    .update(`${call.network}\0${call.authorization.from.toLowerCase()}\0${call.quoteId.toLowerCase()}`)
    .digest("hex");
}

export function feeSplitRequestHash(call: FeeSplitCall): string {
  return createHash("sha256")
    .update(stableJson({
      network: call.network.toLowerCase(),
      quote: {
        ...call.quote,
        seller: call.quote.seller.toLowerCase(),
        feeRecipient: call.quote.feeRecipient.toLowerCase(),
        token: call.quote.token.toLowerCase(),
        splitter: call.quote.splitter.toLowerCase(),
        resourceHash: call.quote.resourceHash.toLowerCase(),
        policyHash: call.quote.policyHash.toLowerCase(),
        salt: call.quote.salt.toLowerCase(),
      },
      quoteId: call.quoteId.toLowerCase(),
      quoteSignature: call.quoteSignature.toLowerCase(),
      authorization: {
        ...call.authorization,
        from: call.authorization.from.toLowerCase(),
        to: call.authorization.to.toLowerCase(),
        nonce: call.authorization.nonce.toLowerCase(),
      },
      buyerSignature: call.buyerSignature.toLowerCase(),
    }))
    .digest("hex");
}

export function feeSplitSnapshot(call: FeeSplitCall): FeeSplitSettlementSnapshot {
  return {
    network: call.network,
    quoteId: call.quoteId.toLowerCase() as Hex,
    payer: call.authorization.from.toLowerCase(),
    seller: call.quote.seller.toLowerCase(),
    feeRecipient: call.quote.feeRecipient.toLowerCase(),
    token: call.quote.token.toLowerCase(),
    splitter: call.quote.splitter.toLowerCase(),
    gross: call.quote.gross,
    feeBps: call.quote.feeBps,
    resourceHash: call.quote.resourceHash.toLowerCase() as Hex,
    policyHash: call.quote.policyHash.toLowerCase() as Hex,
  };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

const RECONCILIATION_OWNER_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH_64 = /^[a-f0-9]{64}$/i;
const HASH_32 = /^0x[a-f0-9]{64}$/i;
const TX_HASH = /^0x[a-f0-9]{64}$/i;
const RAW_UINT = /^(0|[1-9][0-9]{0,77})$/;

function validTerminalAuditInput(input: {
  fingerprint: string;
  requestHash: string;
  transaction: Hex;
  receiptBlockNumber: string;
  receiptBlockHash: Hex;
  reconciliationLeaseOwnerToken?: string;
}): boolean {
  return HASH_64.test(input.fingerprint) && HASH_64.test(input.requestHash) &&
    TX_HASH.test(input.transaction) && RAW_UINT.test(input.receiptBlockNumber) &&
    HASH_32.test(input.receiptBlockHash) && typeof input.reconciliationLeaseOwnerToken === "string" &&
    RECONCILIATION_OWNER_TOKEN.test(input.reconciliationLeaseOwnerToken);
}

interface MemoryEntry {
  record: FeeSplitSettlementRecord;
  reservationToken: string;
}

export type InMemoryReconciliationLeaseOwnerValidator = (ownerToken: string) => boolean;

/** Shared-object test/local store; a new adapter can reuse it to simulate a process restart. */
export class InMemoryFeeSplitSettlementStore implements FeeSplitSettlementStore {
  private readonly entries = new Map<string, MemoryEntry>();

  constructor(private readonly isCurrentReconciliationLeaseOwner?: InMemoryReconciliationLeaseOwnerValidator) {}

  private acceptsLeaseOwnerToken(ownerToken?: string): boolean {
    if (ownerToken === undefined) return true;
    if (!RECONCILIATION_OWNER_TOKEN.test(ownerToken) || !this.isCurrentReconciliationLeaseOwner) return false;
    try {
      return this.isCurrentReconciliationLeaseOwner(ownerToken);
    } catch {
      return false;
    }
  }

  async reserve(call: FeeSplitCall): Promise<FeeSplitReservationResult> {
    const fingerprint = feeSplitFingerprint(call);
    const requestHash = feeSplitRequestHash(call);
    const existing = this.entries.get(fingerprint);
    if (existing) {
      if (existing.record.requestHash !== requestHash) return { kind: "conflict" };
      return { kind: "existing", record: clone(existing.record) };
    }

    const now = new Date().toISOString();
    const reservationToken = randomUUID();
    const record: FeeSplitSettlementRecord = {
      id: randomUUID(),
      fingerprint,
      requestHash,
      status: "reserved",
      snapshot: feeSplitSnapshot(call),
      outboxVersion: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.entries.set(fingerprint, { record, reservationToken });
    return { kind: "reserved", record: clone(record), reservationToken };
  }

  async get(fingerprint: string): Promise<FeeSplitSettlementRecord | null> {
    const entry = this.entries.get(fingerprint);
    return entry ? clone(entry.record) : null;
  }

  async listReconciliationCandidates(limit: number): Promise<FeeSplitSettlementRecord[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new TypeError("Invalid reconciliation batch size");
    const terminalAuditCutoff = Date.now() - 60_000;
    const records = [...this.entries.values()].map(({ record }) => record);
    const terminals = records
      .filter((record) => (record.status === "confirmed" || record.status === "failed") &&
        Boolean(record.receiptBlockHash) && Date.parse(record.updatedAt) < terminalAuditCutoff)
      .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))
      .slice(0, Math.max(1, Math.ceil(limit / 10)));
    const pending = records
      .filter((record) => record.status === "reserved" || record.status === "prepared" || record.status === "submitted" || record.status === "unknown")
      .sort((left, right) => Number(!left.transaction) - Number(!right.transaction) || left.updatedAt.localeCompare(right.updatedAt));
    return [
      ...pending.slice(0, limit - terminals.length),
      ...terminals,
    ]
      .map((record) => clone(record));
  }

  async touchPending(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    reconciliationLeaseOwnerToken?: string;
  }): Promise<boolean> {
    if (!this.acceptsLeaseOwnerToken(input.reconciliationLeaseOwnerToken)) return false;
    const entry = this.entries.get(input.fingerprint);
    if (!entry || entry.record.requestHash !== input.requestHash ||
      entry.record.transaction?.toLowerCase() !== input.transaction.toLowerCase() ||
      (entry.record.status !== "prepared" && entry.record.status !== "submitted" && entry.record.status !== "unknown")) return false;
    entry.record.updatedAt = new Date().toISOString();
    return true;
  }

  async touchTerminalAudit(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    receiptBlockNumber: string;
    receiptBlockHash: Hex;
    reconciliationLeaseOwnerToken?: string;
  }): Promise<boolean> {
    if (input.reconciliationLeaseOwnerToken === undefined || !validTerminalAuditInput(input) ||
      !this.acceptsLeaseOwnerToken(input.reconciliationLeaseOwnerToken)) return false;
    const entry = this.entries.get(input.fingerprint.toLowerCase());
    const record = entry?.record;
    if (!record || record.requestHash.toLowerCase() !== input.requestHash.toLowerCase() ||
      record.transaction?.toLowerCase() !== input.transaction.toLowerCase() ||
      (record.status !== "confirmed" && record.status !== "failed") ||
      record.receiptBlockNumber !== input.receiptBlockNumber ||
      record.receiptBlockHash?.toLowerCase() !== input.receiptBlockHash.toLowerCase()) return false;
    record.updatedAt = new Date().toISOString();
    return true;
  }

  async markTerminalReviewRequired(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    receiptBlockNumber: string;
    receiptBlockHash: Hex;
    reconciliationLeaseOwnerToken?: string;
  }): Promise<boolean> {
    if (input.reconciliationLeaseOwnerToken === undefined || !validTerminalAuditInput(input) ||
      !this.acceptsLeaseOwnerToken(input.reconciliationLeaseOwnerToken)) return false;
    const entry = this.entries.get(input.fingerprint.toLowerCase());
    const record = entry?.record;
    if (!record || record.requestHash.toLowerCase() !== input.requestHash.toLowerCase() ||
      record.transaction?.toLowerCase() !== input.transaction.toLowerCase() ||
      (record.status !== "confirmed" && record.status !== "failed") ||
      record.receiptBlockNumber !== input.receiptBlockNumber ||
      record.receiptBlockHash?.toLowerCase() !== input.receiptBlockHash.toLowerCase()) return false;
    record.status = "unknown";
    record.result = {
      success: false,
      transaction: record.transaction,
      network: record.snapshot.network as `${string}:${string}`,
      errorReason: "settlement_finality_violation",
      errorMessage: "Settlement could not be verified",
    };
    record.updatedAt = new Date().toISOString();
    return true;
  }

  async markPrepared(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    transactionPlan: FeeSplitTransactionPlan;
    encryptedSignedTransaction: string;
  }): Promise<FeeSplitPrepareResult> {
    const entry = this.entries.get(input.fingerprint);
    if (!entry || entry.record.requestHash !== input.requestHash) return { kind: "unavailable" };
    if (entry.record.outboxVersion !== 1) return { kind: "legacy" };
    if (entry.record.status === "prepared") {
      return entry.record.transaction?.toLowerCase() === input.transaction.toLowerCase()
        ? { kind: "existing", record: clone(entry.record) }
        : { kind: "relayer_busy" };
    }
    if (entry.record.status !== "reserved" || !/^0x[a-f0-9]{64}$/i.test(input.transaction)) {
      return { kind: "unavailable" };
    }
    const snapshotChainId = Number(/^eip155:([1-9][0-9]{0,19})$/.exec(entry.record.snapshot.network)?.[1]);
    if (input.transactionPlan.chainId !== snapshotChainId ||
      input.transactionPlan.to.toLowerCase() !== entry.record.snapshot.splitter.toLowerCase() ||
      input.transactionPlan.value !== "0") return { kind: "unavailable" };
    const active = [...this.entries.values()].some(({ record }) =>
      record.fingerprint !== input.fingerprint &&
      record.transactionPlan?.chainId === input.transactionPlan.chainId &&
      record.transactionPlan.relayerAddress.toLowerCase() === input.transactionPlan.relayerAddress.toLowerCase() &&
      (record.status === "prepared" || record.status === "submitted" || record.status === "unknown"));
    if (active) return { kind: "relayer_busy" };
    const nonceConflict = [...this.entries.values()].some(({ record }) =>
      record.fingerprint !== input.fingerprint &&
      record.transactionPlan?.chainId === input.transactionPlan.chainId &&
      record.transactionPlan.relayerAddress.toLowerCase() === input.transactionPlan.relayerAddress.toLowerCase() &&
      record.transactionPlan.nonce === input.transactionPlan.nonce);
    if (nonceConflict) return { kind: "relayer_busy" };

    entry.record.status = "prepared";
    entry.record.transaction = input.transaction.toLowerCase() as Hex;
    entry.record.transactionPlan = clone(input.transactionPlan);
    if (input.transactionPlan.totalFeeReserveWei !== undefined) {
      entry.record.totalFeeReserveWei = input.transactionPlan.totalFeeReserveWei;
    }
    entry.record.encryptedSignedTransaction = input.encryptedSignedTransaction;
    entry.record.updatedAt = new Date().toISOString();
    return { kind: "prepared", record: clone(entry.record) };
  }

  async markSubmitted(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    reconciliationLeaseOwnerToken?: string;
  }): Promise<boolean> {
    if (!this.acceptsLeaseOwnerToken(input.reconciliationLeaseOwnerToken)) return false;
    const entry = this.entries.get(input.fingerprint);
    if (!entry || entry.record.requestHash !== input.requestHash) return false;
    if (entry.record.status === "submitted" || entry.record.status === "unknown") {
      return entry.record.transaction?.toLowerCase() === input.transaction.toLowerCase();
    }
    if (entry.record.status !== "prepared" || entry.record.transaction?.toLowerCase() !== input.transaction.toLowerCase()) return false;
    entry.record.status = "submitted";
    entry.record.updatedAt = new Date().toISOString();
    return true;
  }

  async markNonceConflict(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    result: SettleResponse;
    reconciliationLeaseOwnerToken?: string;
  }): Promise<boolean> {
    if (!this.acceptsLeaseOwnerToken(input.reconciliationLeaseOwnerToken)) return false;
    const entry = this.entries.get(input.fingerprint);
    if (!entry || entry.record.requestHash !== input.requestHash ||
      entry.record.transaction?.toLowerCase() !== input.transaction.toLowerCase() ||
      (entry.record.status !== "prepared" && entry.record.status !== "submitted" && entry.record.status !== "unknown")) return false;
    entry.record.status = "unknown";
    entry.record.result = clone(input.result);
    entry.record.updatedAt = new Date().toISOString();
    return true;
  }

  async markPreparationFailed(input: {
    fingerprint: string;
    requestHash: string;
    result: SettleResponse;
  }): Promise<boolean> {
    const entry = this.entries.get(input.fingerprint);
    if (!entry || entry.record.requestHash !== input.requestHash ||
      entry.record.outboxVersion !== 1 || entry.record.status !== "reserved") return false;
    entry.record.status = "failed";
    entry.record.result = clone(input.result);
    entry.record.updatedAt = new Date().toISOString();
    return true;
  }

  async markSimulationFailed(input: {
    fingerprint: string;
    requestHash: string;
    reservationToken: string;
    result: SettleResponse;
  }): Promise<boolean> {
    return this.finishWithoutTransaction(input, "failed");
  }

  async markSubmissionUnknown(input: {
    fingerprint: string;
    requestHash: string;
    reservationToken: string;
    result: SettleResponse;
  }): Promise<boolean> {
    return this.finishWithoutTransaction(input, "unknown");
  }

  private async finishWithoutTransaction(
    input: { fingerprint: string; requestHash: string; reservationToken: string; result: SettleResponse },
    status: "failed" | "unknown",
  ): Promise<boolean> {
    const entry = this.entries.get(input.fingerprint);
    if (
      !entry ||
      entry.record.requestHash !== input.requestHash ||
      entry.record.status !== "reserved" ||
      entry.reservationToken !== input.reservationToken
    ) return false;
    entry.record.status = status;
    entry.record.result = clone(input.result);
    entry.record.updatedAt = new Date().toISOString();
    return true;
  }

  async finalize(input: {
    fingerprint: string;
    requestHash: string;
    transaction: Hex;
    receiptBlockNumber?: string;
    receiptBlockHash?: Hex;
    actualFeeBreakdown?: FeeSplitActualFeeBreakdown;
    status: "confirmed" | "failed";
    result: SettleResponse;
    reconciliationLeaseOwnerToken?: string;
  }): Promise<boolean> {
    if (!this.acceptsLeaseOwnerToken(input.reconciliationLeaseOwnerToken)) return false;
    const entry = this.entries.get(input.fingerprint);
    if (!entry || entry.record.requestHash !== input.requestHash) return false;
    const storedHash = entry.record.transaction?.toLowerCase();
    if (storedHash !== input.transaction.toLowerCase()) return false;
    if (entry.record.status === "confirmed" || entry.record.status === "failed") {
      return entry.record.status === input.status;
    }
    if (entry.record.status !== "prepared" && entry.record.status !== "submitted" && entry.record.status !== "unknown") return false;
    entry.record.status = input.status;
    entry.record.result = clone(input.result);
    if (input.actualFeeBreakdown) entry.record.actualFeeBreakdown = clone(input.actualFeeBreakdown);
    entry.record.encryptedSignedTransaction = undefined;
    if (input.receiptBlockNumber !== undefined) entry.record.receiptBlockNumber = input.receiptBlockNumber;
    if (input.receiptBlockHash !== undefined) entry.record.receiptBlockHash = input.receiptBlockHash.toLowerCase() as Hex;
    entry.record.updatedAt = new Date().toISOString();
    return true;
  }

  snapshot(): FeeSplitSettlementRecord[] {
    return [...this.entries.values()].map(({ record }) => clone(record));
  }
}
