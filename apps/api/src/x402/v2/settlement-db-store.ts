import { randomUUID } from "node:crypto";
import type { Hex } from "viem";
import type { SettleResponse } from "@x402/core/types";
import {
  feeSplitFingerprint,
  feeSplitRequestHash,
  feeSplitSnapshot,
  type FeeSplitPrepareResult,
  type FeeSplitLedgerStatus,
  type FeeSplitReservationResult,
  type FeeSplitActualFeeBreakdown,
  type FeeSplitSettlementRecord,
  type FeeSplitSettlementSnapshot,
  type FeeSplitSettlementStore,
  type FeeSplitTransactionPlan,
} from "./settlement-store.js";
import { isSupportedSignedTransactionCiphertextEnvelope } from "./signed-transaction-keyring.js";

interface SqlRow { [key: string]: unknown }
interface SqlExecutor { unsafe(query: string, parameters?: unknown[]): Promise<unknown[]> }
export interface FeeSplitSettlementSqlClient extends SqlExecutor {
  begin<T>(callback: (transaction: SqlExecutor) => Promise<T>): Promise<T>;
}

export interface FeeSplitSettlementBudgetPolicy {
  maxDailySettlements: number;
  maxDailyGasWei: bigint;
  maxGasPerSettlementWei: bigint;
  maxDailyTotalFeeWei?: bigint;
  maxTotalFeePerSettlementWei?: bigint;
}

const HASH_64 = /^[a-f0-9]{64}$/i;
const HASH_32 = /^0x[a-f0-9]{64}$/i;
const ADDRESS = /^0x[a-f0-9]{40}$/i;
const TX_HASH = /^0x[a-f0-9]{64}$/i;
const RAW_UINT = /^(0|[1-9][0-9]{0,77})$/;
const MAX_DB_UINT78 = 10n ** 78n - 1n;
const VALID_STATUS = new Set<FeeSplitLedgerStatus>([
  "reserved", "prepared", "submitted", "confirmed", "failed", "unknown",
]);

async function rows<T extends SqlRow>(
  executor: SqlExecutor,
  query: string,
  parameters: unknown[] = [],
): Promise<T[]> {
  return await executor.unsafe(query, parameters) as T[];
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseObject(value: unknown): Record<string, unknown> | undefined {
  let parsed = value;
  if (typeof parsed === "string") {
    try { parsed = JSON.parse(parsed) as unknown; } catch { return undefined; }
  }
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : undefined;
}

function parseTransactionPlan(value: unknown): FeeSplitTransactionPlan | undefined {
  const raw = parseObject(value);
  if (!raw) return undefined;
  const chainId = Number(raw.chainId);
  const nonce = Number(raw.nonce);
  const isUint = (field: unknown): field is string =>
    typeof field === "string" && /^(0|[1-9][0-9]{0,77})$/.test(field);
  if (
    !Number.isSafeInteger(chainId) || chainId < 1 || !Number.isSafeInteger(nonce) || nonce < 0 ||
    typeof raw.relayerAddress !== "string" || !ADDRESS.test(raw.relayerAddress) ||
    typeof raw.to !== "string" || !ADDRESS.test(raw.to) ||
    !isUint(raw.value) || !isUint(raw.gas) ||
    typeof raw.dataHash !== "string" || !HASH_32.test(raw.dataHash) ||
    !["legacy", "eip2930", "eip1559"].includes(String(raw.type))
  ) return undefined;
  const plan: FeeSplitTransactionPlan = {
    chainId,
    relayerAddress: raw.relayerAddress.toLowerCase(),
    nonce,
    to: raw.to.toLowerCase(),
    value: raw.value,
    dataHash: raw.dataHash.toLowerCase() as Hex,
    gas: raw.gas,
    type: raw.type as FeeSplitTransactionPlan["type"],
  };
  for (const field of [
    "gasPrice", "maxFeePerGas", "maxPriorityFeePerGas",
    "l1FeeReserveWei", "operatorFeeReserveWei", "totalFeeReserveWei",
  ] as const) {
    const fee = raw[field];
    if (fee !== undefined) {
      if (!isUint(fee)) return undefined;
      plan[field] = fee;
    }
  }
  const hasBaseFeeFields = plan.l1FeeReserveWei !== undefined ||
    plan.operatorFeeReserveWei !== undefined || plan.totalFeeReserveWei !== undefined;
  if (hasBaseFeeFields) {
    const l2Fee = transactionGasCostWei(plan);
    if (plan.l1FeeReserveWei === undefined || plan.operatorFeeReserveWei === undefined ||
      plan.totalFeeReserveWei === undefined || l2Fee === undefined ||
      BigInt(plan.totalFeeReserveWei) !== l2Fee + BigInt(plan.l1FeeReserveWei) + BigInt(plan.operatorFeeReserveWei)) {
      return undefined;
    }
  }
  return plan;
}

function persistenceSafeResult(result: SettleResponse): Record<string, unknown> {
  const safe: Record<string, unknown> = { success: result.success === true };
  if (typeof result.errorReason === "string" && /^[a-z0-9_]{1,100}$/i.test(result.errorReason)) {
    safe.errorReason = result.errorReason;
  }
  if (typeof result.transaction === "string" && TX_HASH.test(result.transaction)) {
    safe.transaction = result.transaction.toLowerCase();
  }
  if (typeof result.network === "string" && /^[a-z0-9:-]{1,80}$/i.test(result.network)) safe.network = result.network;
  if (typeof result.payer === "string" && ADDRESS.test(result.payer)) safe.payer = result.payer.toLowerCase();
  if (typeof result.amount === "string" && RAW_UINT.test(result.amount)) safe.amount = result.amount;
  const extra = parseObject(result.extra);
  if (result.errorReason === "settlement_nonce_conflict" && extra) {
    const conflictingHash = stringValue(extra.conflictingTransactionHash);
    const relayerAddress = stringValue(extra.relayerAddress);
    const nonce = stringValue(extra.nonce);
    if (conflictingHash && TX_HASH.test(conflictingHash) && relayerAddress && ADDRESS.test(relayerAddress) &&
      nonce && RAW_UINT.test(nonce)) {
      safe.extra = {
        conflictingTransactionHash: conflictingHash.toLowerCase(),
        relayerAddress: relayerAddress.toLowerCase(),
        nonce,
      };
    }
  }
  if (result.success !== true && result.errorMessage) safe.errorMessage = "Settlement could not be verified";
  return safe;
}

function mapResult(value: unknown): SettleResponse | undefined {
  const raw = parseObject(value);
  if (!raw || typeof raw.success !== "boolean" || typeof raw.network !== "string" ||
    !/^[a-z0-9:-]{1,80}$/i.test(raw.network)) return undefined;
  const result: SettleResponse = {
    success: raw.success,
    transaction: typeof raw.transaction === "string" && (raw.transaction === "" || TX_HASH.test(raw.transaction))
      ? raw.transaction.toLowerCase()
      : "",
    network: raw.network as `${string}:${string}`,
  };
  if (typeof raw.errorReason === "string" && /^[a-z0-9_]{1,100}$/i.test(raw.errorReason)) result.errorReason = raw.errorReason;
  if (typeof raw.transaction === "string" && TX_HASH.test(raw.transaction)) result.transaction = raw.transaction.toLowerCase();
  if (typeof raw.payer === "string" && ADDRESS.test(raw.payer)) result.payer = raw.payer.toLowerCase() as `0x${string}`;
  if (typeof raw.amount === "string" && RAW_UINT.test(raw.amount)) result.amount = raw.amount;
  const extra = parseObject(raw.extra);
  if (result.errorReason === "settlement_nonce_conflict" && extra) {
    const conflictingHash = stringValue(extra.conflictingTransactionHash);
    const relayerAddress = stringValue(extra.relayerAddress);
    const nonce = stringValue(extra.nonce);
    if (conflictingHash && TX_HASH.test(conflictingHash) && relayerAddress && ADDRESS.test(relayerAddress) &&
      nonce && RAW_UINT.test(nonce)) {
      result.extra = {
        conflictingTransactionHash: conflictingHash.toLowerCase(),
        relayerAddress: relayerAddress.toLowerCase(),
        nonce,
      };
    }
  }
  if (raw.success === false && typeof raw.errorMessage === "string") result.errorMessage = "Settlement could not be verified";
  return result;
}

function mapRecord(row: SqlRow): FeeSplitSettlementRecord | null {
  const id = stringValue(row.id);
  const fingerprint = stringValue(row.fingerprint);
  const requestHash = stringValue(row.request_hash);
  const status = stringValue(row.status);
  const network = stringValue(row.network);
  const quoteId = stringValue(row.quote_id);
  const payer = stringValue(row.payer_address);
  const seller = stringValue(row.seller_address);
  const feeRecipient = stringValue(row.fee_recipient_address);
  const token = stringValue(row.token_address);
  const splitter = stringValue(row.splitter_address);
  const gross = stringValue(row.gross_raw);
  const feeBps = Number(row.fee_bps);
  const resourceHash = stringValue(row.resource_hash);
  const policyHash = stringValue(row.policy_hash);
  const createdAt = row.created_at instanceof Date ? row.created_at.toISOString() : stringValue(row.created_at);
  const updatedAt = row.updated_at instanceof Date ? row.updated_at.toISOString() : stringValue(row.updated_at);
  if (
    !id || !fingerprint || !HASH_64.test(fingerprint) || !requestHash || !HASH_64.test(requestHash) ||
    !status || !VALID_STATUS.has(status as FeeSplitLedgerStatus) || !network || !quoteId || !HASH_32.test(quoteId) ||
    !payer || !ADDRESS.test(payer) || !seller || !ADDRESS.test(seller) || !feeRecipient || !ADDRESS.test(feeRecipient) ||
    !token || !ADDRESS.test(token) || !splitter || !ADDRESS.test(splitter) || !gross || !RAW_UINT.test(gross) ||
    !Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10_000 ||
    !resourceHash || !HASH_32.test(resourceHash) || !policyHash || !HASH_32.test(policyHash) ||
    !createdAt || !updatedAt
  ) return null;
  const transactionHash = stringValue(row.transaction_hash);
  if (transactionHash && !TX_HASH.test(transactionHash)) return null;
  const outboxVersionValue = row.outbox_version;
  const outboxVersion = outboxVersionValue === null || outboxVersionValue === undefined
    ? undefined
    : Number(outboxVersionValue);
  if (outboxVersion !== undefined && outboxVersion !== 1) return null;
  const transactionPlan = row.transaction_plan === null || row.transaction_plan === undefined
    ? undefined
    : parseTransactionPlan(row.transaction_plan);
  if (row.transaction_plan !== null && row.transaction_plan !== undefined && !transactionPlan) return null;
  const encryptedSignedTransaction = stringValue(row.encrypted_signed_transaction);
  if (encryptedSignedTransaction && encryptedSignedTransaction.length > 16_384) return null;
  if (status === "prepared" && (!transactionHash || !transactionPlan || !encryptedSignedTransaction || outboxVersion !== 1)) return null;
  if (transactionPlan && transactionHash && (
    transactionPlan.relayerAddress.toLowerCase() !== stringValue(row.relayer_address)?.toLowerCase() ||
    transactionPlan.chainId !== Number(row.transaction_chain_id) ||
    transactionPlan.nonce !== Number(row.relayer_nonce)
  )) return null;
  const receiptBlockNumber = stringValue(row.receipt_block_number);
  const receiptBlockHash = stringValue(row.receipt_block_hash);
  if (receiptBlockNumber && !RAW_UINT.test(receiptBlockNumber)) return null;
  if (receiptBlockHash && !HASH_32.test(receiptBlockHash)) return null;
  const totalFeeReserveRaw = row.total_fee_reserve_raw;
  const totalFeeReserveWei = totalFeeReserveRaw === null || totalFeeReserveRaw === undefined
    ? undefined
    : stringValue(totalFeeReserveRaw);
  if (totalFeeReserveRaw !== null && totalFeeReserveRaw !== undefined &&
    (!totalFeeReserveWei || !RAW_UINT.test(totalFeeReserveWei))) return null;
  const actualFeeRaw = [row.actual_l2_fee_raw, row.actual_l1_fee_raw,
    row.actual_operator_fee_raw, row.actual_total_fee_raw];
  let actualFeeBreakdown: FeeSplitActualFeeBreakdown | undefined;
  if (actualFeeRaw.some((value) => value !== null && value !== undefined)) {
    const [l2FeeWei, l1FeeWei, operatorFeeWei, totalFeeWei] = actualFeeRaw.map(stringValue);
    if (!l2FeeWei || !l1FeeWei || !operatorFeeWei || !totalFeeWei ||
      !RAW_UINT.test(l2FeeWei) || !RAW_UINT.test(l1FeeWei) || !RAW_UINT.test(operatorFeeWei) ||
      !RAW_UINT.test(totalFeeWei) || BigInt(totalFeeWei) !== BigInt(l2FeeWei) + BigInt(l1FeeWei) + BigInt(operatorFeeWei)) {
      return null;
    }
    actualFeeBreakdown = { l2FeeWei, l1FeeWei, operatorFeeWei, totalFeeWei };
  }
  if (totalFeeReserveWei && transactionPlan?.totalFeeReserveWei !== undefined &&
    totalFeeReserveWei !== transactionPlan.totalFeeReserveWei) return null;
  const snapshot: FeeSplitSettlementSnapshot = {
    network,
    quoteId: quoteId.toLowerCase() as Hex,
    payer: payer.toLowerCase(),
    seller: seller.toLowerCase(),
    feeRecipient: feeRecipient.toLowerCase(),
    token: token.toLowerCase(),
    splitter: splitter.toLowerCase(),
    gross,
    feeBps,
    resourceHash: resourceHash.toLowerCase() as Hex,
    policyHash: policyHash.toLowerCase() as Hex,
  };
  const result = mapResult(row.result);
  return {
    id,
    fingerprint: fingerprint.toLowerCase(),
    requestHash: requestHash.toLowerCase(),
    status: status as FeeSplitLedgerStatus,
    snapshot,
    ...(outboxVersion === 1 ? { outboxVersion: 1 as const } : {}),
    ...(transactionHash ? { transaction: transactionHash.toLowerCase() as Hex } : {}),
    ...(transactionPlan ? { transactionPlan } : {}),
    ...(totalFeeReserveWei ? { totalFeeReserveWei } : {}),
    ...(actualFeeBreakdown ? { actualFeeBreakdown } : {}),
    ...(encryptedSignedTransaction ? { encryptedSignedTransaction } : {}),
    ...(receiptBlockNumber ? { receiptBlockNumber } : {}),
    ...(receiptBlockHash ? { receiptBlockHash: receiptBlockHash.toLowerCase() as Hex } : {}),
    ...(result ? { result } : {}),
    createdAt,
    updatedAt,
  };
}

const SELECT_COLUMNS = `id, fingerprint, request_hash, status, network, quote_id,
  payer_address, seller_address, fee_recipient_address, token_address, splitter_address,
  gross_raw, fee_bps, resource_hash, policy_hash, outbox_version, transaction_hash,
  transaction_chain_id, relayer_address, relayer_nonce, transaction_plan,
  gas_cost_raw, total_fee_reserve_raw, actual_l2_fee_raw, actual_l1_fee_raw,
  actual_operator_fee_raw, actual_total_fee_raw, encrypted_signed_transaction,
  prepared_at, receipt_block_number, receipt_block_hash,
  result, created_at, updated_at`;

function snapshotValues(snapshot: FeeSplitSettlementSnapshot): unknown[] {
  return [
    snapshot.network,
    snapshot.quoteId.toLowerCase(),
    snapshot.payer.toLowerCase(),
    snapshot.seller.toLowerCase(),
    snapshot.feeRecipient.toLowerCase(),
    snapshot.token.toLowerCase(),
    snapshot.splitter.toLowerCase(),
    snapshot.gross,
    snapshot.feeBps,
    snapshot.resourceHash.toLowerCase(),
    snapshot.policyHash.toLowerCase(),
  ];
}

function validTransaction(value: string): boolean { return TX_HASH.test(value); }

function transactionGasCostWei(plan: FeeSplitTransactionPlan): bigint | undefined {
  const feePerGas = plan.type === "eip1559" ? plan.maxFeePerGas : plan.gasPrice;
  if (!feePerGas || !RAW_UINT.test(plan.gas) || !RAW_UINT.test(feePerGas)) return undefined;
  const gasCost = BigInt(plan.gas) * BigInt(feePerGas);
  return gasCost > 0n && gasCost <= MAX_DB_UINT78 ? gasCost : undefined;
}

function transactionTotalFeeReserveWei(plan: FeeSplitTransactionPlan): bigint | undefined {
  if (!plan.totalFeeReserveWei || !RAW_UINT.test(plan.totalFeeReserveWei)) return undefined;
  const total = BigInt(plan.totalFeeReserveWei);
  return total > 0n && total <= MAX_DB_UINT78 ? total : undefined;
}

function validActualFeeBreakdown(value: FeeSplitActualFeeBreakdown | undefined): boolean {
  if (!value || !RAW_UINT.test(value.l2FeeWei) || !RAW_UINT.test(value.l1FeeWei) ||
    !RAW_UINT.test(value.operatorFeeWei) || !RAW_UINT.test(value.totalFeeWei)) return false;
  return BigInt(value.l2FeeWei) > 0n &&
    BigInt(value.totalFeeWei) === BigInt(value.l2FeeWei) + BigInt(value.l1FeeWei) + BigInt(value.operatorFeeWei);
}

const RECONCILIATION_OWNER_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function hasLiveReconciliationLease(transaction: SqlExecutor, ownerToken: string): Promise<boolean> {
  if (!RECONCILIATION_OWNER_TOKEN.test(ownerToken)) return false;
  const locked = await rows(transaction,
    `SELECT owner_token
       FROM x402_fee_split_reconciliation_leases
      WHERE lease_key = 'global' AND owner_token = $1::uuid
      FOR UPDATE`,
    [ownerToken],
  );
  if (locked.length !== 1) return false;

  // Evaluate time only after the row lock: renew/release/replacement cannot race this mutation.
  const live = await rows<{ is_live: unknown }>(transaction,
    `SELECT lease_expires_at > clock_timestamp() AS is_live
       FROM x402_fee_split_reconciliation_leases
      WHERE lease_key = 'global' AND owner_token = $1::uuid`,
    [ownerToken],
  );
  return live[0]?.is_live === true;
}

function validateBudgetPolicy(policy: FeeSplitSettlementBudgetPolicy | undefined): void {
  if (!policy) return;
  if (!Number.isSafeInteger(policy.maxDailySettlements) || policy.maxDailySettlements < 1 ||
    policy.maxDailyGasWei <= 0n || policy.maxDailyGasWei > MAX_DB_UINT78 ||
    policy.maxGasPerSettlementWei <= 0n || policy.maxGasPerSettlementWei > policy.maxDailyGasWei) {
    throw new TypeError("Invalid fee-split settlement budget policy");
  }
  if ((policy.maxDailyTotalFeeWei === undefined) !== (policy.maxTotalFeePerSettlementWei === undefined)) {
    throw new TypeError("Daily and per-settlement total fee caps must be configured together");
  }
  if (policy.maxDailyTotalFeeWei !== undefined && policy.maxTotalFeePerSettlementWei !== undefined &&
    (policy.maxDailyTotalFeeWei <= 0n || policy.maxDailyTotalFeeWei > MAX_DB_UINT78 ||
      policy.maxTotalFeePerSettlementWei <= 0n ||
      policy.maxTotalFeePerSettlementWei > policy.maxDailyTotalFeeWei)) {
    throw new TypeError("Invalid all-in fee-split budget policy");
  }
}

export function createFeeSplitSettlementDbStore(
  sqlClient: FeeSplitSettlementSqlClient,
  budgetPolicy?: FeeSplitSettlementBudgetPolicy,
): FeeSplitSettlementStore {
  validateBudgetPolicy(budgetPolicy);
  return {
    async reserve(call): Promise<FeeSplitReservationResult> {
      const fingerprint = feeSplitFingerprint(call);
      const requestHash = feeSplitRequestHash(call);
      const snapshot = feeSplitSnapshot(call);
      const reservationToken = randomUUID();
      try {
        return await sqlClient.begin(async (transaction) => {
          if (budgetPolicy) {
            // Every Production instance shares this transaction-scoped network lock.
            // Count and insert are therefore one atomic daily-cap decision.
            await rows(transaction,
              "SELECT pg_advisory_xact_lock(hashtext('x402_fee_split_budget'), hashtext($1)) AS locked",
              [call.network.toLowerCase()],
            );
            const existingRows = await rows(transaction,
              `SELECT ${SELECT_COLUMNS}
                 FROM x402_fee_split_settlements
                WHERE fingerprint = $1
                FOR UPDATE`,
              [fingerprint],
            );
            const existing = existingRows[0] ? mapRecord(existingRows[0]) : null;
            if (existing) {
              return existing.requestHash === requestHash
                ? { kind: "existing", record: existing }
                : { kind: "conflict" };
            }
            const usageRows = await rows<{ settlement_count: unknown }>(transaction,
              `SELECT COUNT(*)::text AS settlement_count
                 FROM x402_fee_split_settlements
                WHERE network = $1
                  AND created_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
                  AND (status <> 'failed' OR transaction_hash IS NOT NULL)`,
              [call.network],
            );
            let settlementCount: bigint;
            try { settlementCount = BigInt(String(usageRows[0]?.settlement_count ?? "0")); }
            catch { return { kind: "unavailable" }; }
            if (settlementCount >= BigInt(budgetPolicy.maxDailySettlements)) {
              return { kind: "budget_exceeded" };
            }
          }
          const inserted = await rows(transaction,
            `INSERT INTO x402_fee_split_settlements
                    (fingerprint, request_hash, reservation_token, status, outbox_version, network, quote_id,
                     payer_address, seller_address, fee_recipient_address, token_address,
                     splitter_address, gross_raw, fee_bps, resource_hash, policy_hash)
             VALUES ($1, $2, $3, 'reserved', 1, $4, $5, $6, $7, $8, $9, $10, $11::numeric, $12, $13, $14)
             ON CONFLICT (fingerprint) DO NOTHING
             RETURNING ${SELECT_COLUMNS}`,
            [fingerprint, requestHash, reservationToken, ...snapshotValues(snapshot)],
          );
          if (inserted[0]) {
            const record = mapRecord(inserted[0]);
            return record ? { kind: "reserved", record, reservationToken } : { kind: "unavailable" };
          }
          const existingRows = await rows(transaction,
            `SELECT ${SELECT_COLUMNS}
               FROM x402_fee_split_settlements
              WHERE fingerprint = $1
              FOR UPDATE`,
            [fingerprint],
          );
          const existing = existingRows[0] ? mapRecord(existingRows[0]) : null;
          if (!existing) return { kind: "unavailable" };
          return existing.requestHash === requestHash
            ? { kind: "existing", record: existing }
            : { kind: "conflict" };
        });
      } catch {
        return { kind: "unavailable" };
      }
    },

    async get(fingerprint) {
      if (!HASH_64.test(fingerprint)) return null;
      const found = await rows(sqlClient,
        `SELECT ${SELECT_COLUMNS}
           FROM x402_fee_split_settlements
          WHERE fingerprint = $1
          LIMIT 1`,
        [fingerprint.toLowerCase()],
      );
      return found[0] ? mapRecord(found[0]) : null;
    },

    async listReconciliationCandidates(limit) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new TypeError("Invalid reconciliation batch size");
      const terminalLimit = Math.max(1, Math.ceil(limit / 10));
      const [terminalRows, pendingRows] = await Promise.all([
        rows(sqlClient,
          `SELECT ${SELECT_COLUMNS}
             FROM x402_fee_split_settlements
            WHERE status IN ('confirmed', 'failed') AND receipt_block_hash IS NOT NULL
              AND updated_at < now() - interval '1 minute'
            ORDER BY updated_at ASC
            LIMIT $1`,
          [terminalLimit],
        ),
        rows(sqlClient,
          `SELECT ${SELECT_COLUMNS}
             FROM x402_fee_split_settlements
            WHERE status IN ('reserved', 'prepared', 'submitted', 'unknown')
            ORDER BY CASE WHEN transaction_hash IS NOT NULL THEN 0 ELSE 1 END, updated_at ASC
            LIMIT $1`,
          [limit],
        ),
      ]);
      const terminals = terminalRows.flatMap((row) => {
        const record = mapRecord(row);
        return record ? [record] : [];
      });
      const pending = pendingRows.flatMap((row) => {
        const record = mapRecord(row);
        return record ? [record] : [];
      });
      return [...pending.slice(0, limit - terminals.length), ...terminals];
    },

    async touchPending(input) {
      if (!HASH_64.test(input.fingerprint) || !HASH_64.test(input.requestHash) || !validTransaction(input.transaction)) return false;
      const update = async (executor: SqlExecutor) => {
        const updated = await rows(executor,
          `UPDATE x402_fee_split_settlements
              SET updated_at = now()
            WHERE fingerprint = $1 AND request_hash = $2 AND transaction_hash = $3
              AND status IN ('prepared', 'submitted', 'unknown')
            RETURNING id`,
          [input.fingerprint.toLowerCase(), input.requestHash.toLowerCase(), input.transaction.toLowerCase()],
        );
        return updated.length === 1;
      };
      const ownerToken = input.reconciliationLeaseOwnerToken;
      if (ownerToken === undefined) return update(sqlClient);
      return sqlClient.begin(async (transaction) => {
        if (!await hasLiveReconciliationLease(transaction, ownerToken)) return false;
        return update(transaction);
      });
    },

    async touchTerminalAudit(input) {
      if (!HASH_64.test(input.fingerprint) || !HASH_64.test(input.requestHash) ||
        !validTransaction(input.transaction) || !RAW_UINT.test(input.receiptBlockNumber) ||
        !HASH_32.test(input.receiptBlockHash)) return false;
      const ownerToken = input.reconciliationLeaseOwnerToken;
      if (ownerToken === undefined) return false;
      return sqlClient.begin(async (transaction) => {
        if (!await hasLiveReconciliationLease(transaction, ownerToken)) return false;
        const updated = await rows(transaction,
          `UPDATE x402_fee_split_settlements
              SET updated_at = now()
            WHERE fingerprint = $1 AND request_hash = $2 AND transaction_hash = $3
              AND status IN ('confirmed', 'failed')
              AND receipt_block_number = $4::numeric AND receipt_block_hash = $5
            RETURNING id`,
          [input.fingerprint.toLowerCase(), input.requestHash.toLowerCase(), input.transaction.toLowerCase(),
            input.receiptBlockNumber, input.receiptBlockHash.toLowerCase()],
        );
        return updated.length === 1;
      });
    },

    async markTerminalReviewRequired(input) {
      if (!HASH_64.test(input.fingerprint) || !HASH_64.test(input.requestHash) ||
        !validTransaction(input.transaction) || !RAW_UINT.test(input.receiptBlockNumber) ||
        !HASH_32.test(input.receiptBlockHash)) return false;
      const ownerToken = input.reconciliationLeaseOwnerToken;
      if (ownerToken === undefined) return false;
      return sqlClient.begin(async (transaction) => {
        if (!await hasLiveReconciliationLease(transaction, ownerToken)) return false;
        const updated = await rows(transaction,
          `UPDATE x402_fee_split_settlements
              SET status = 'unknown',
                  result = jsonb_build_object(
                    'success', false,
                    'transaction', transaction_hash,
                    'network', network,
                    'errorReason', 'settlement_finality_violation',
                    'errorMessage', 'Settlement could not be verified'
                  ),
                  safe_error_code = 'settlement_finality_violation',
                  updated_at = now(), completed_at = NULL
            WHERE fingerprint = $1 AND request_hash = $2 AND transaction_hash = $3
              AND status IN ('confirmed', 'failed')
              AND receipt_block_number = $4::numeric AND receipt_block_hash = $5
            RETURNING id`,
          [input.fingerprint.toLowerCase(), input.requestHash.toLowerCase(), input.transaction.toLowerCase(),
            input.receiptBlockNumber, input.receiptBlockHash.toLowerCase()],
        );
        return updated.length === 1;
      });
    },

    async markPrepared(input): Promise<FeeSplitPrepareResult> {
      const fingerprint = input.fingerprint.toLowerCase();
      const requestHash = input.requestHash.toLowerCase();
      const transactionHash = input.transaction.toLowerCase();
      const plan = parseTransactionPlan(input.transactionPlan);
      if (!HASH_64.test(fingerprint) || !HASH_64.test(requestHash) || !validTransaction(transactionHash) ||
        !plan || typeof input.encryptedSignedTransaction !== "string" ||
        input.encryptedSignedTransaction.length > 16_384 ||
        !isSupportedSignedTransactionCiphertextEnvelope(input.encryptedSignedTransaction)) {
        return { kind: "unavailable" };
      }
      const gasCostWei = transactionGasCostWei(plan);
      if (budgetPolicy && (!gasCostWei || gasCostWei > budgetPolicy.maxGasPerSettlementWei)) {
        return { kind: "budget_exceeded" };
      }
      const totalFeeReserveWei = transactionTotalFeeReserveWei(plan);
      if (budgetPolicy?.maxTotalFeePerSettlementWei !== undefined &&
        (!totalFeeReserveWei || totalFeeReserveWei > budgetPolicy.maxTotalFeePerSettlementWei)) {
        return { kind: "budget_exceeded" };
      }
      try {
        return await sqlClient.begin(async (transaction) => {
          // Acquire the shared budget lock before row/relayer locks, matching reserve() and avoiding
          // lock-order deadlocks with a duplicate reservation. This transaction never performs RPC.
          if (budgetPolicy) {
            await rows(transaction,
              "SELECT pg_advisory_xact_lock(hashtext('x402_fee_split_budget'), hashtext($1)) AS locked",
              [`eip155:${plan.chainId}`],
            );
          }
          // Serialize nonce assignment/persistence for this network and relayer. No RPC send is allowed
          // until this transaction commits the signed bytes and their locally computed hash.
          await rows(transaction,
            "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2)) AS locked",
            [`${plan.chainId}`, plan.relayerAddress.toLowerCase()],
          );
          const currentRows = await rows(transaction,
            `SELECT ${SELECT_COLUMNS} FROM x402_fee_split_settlements
              WHERE fingerprint = $1 AND request_hash = $2 FOR UPDATE`,
            [fingerprint, requestHash],
          );
          const current = currentRows[0] ? mapRecord(currentRows[0]) : null;
          if (!current) return { kind: "unavailable" };
          if (current.outboxVersion !== 1) return { kind: "legacy" };
          if (current.status === "prepared") {
            return current.transaction?.toLowerCase() === transactionHash
              ? { kind: "existing", record: current }
              : { kind: "relayer_busy" };
          }
          if (current.status !== "reserved" || current.transaction) return { kind: "unavailable" };
          const chainIdForSnapshot = Number(/^eip155:([1-9][0-9]{0,19})$/.exec(current.snapshot.network)?.[1]);
          if (plan.chainId !== chainIdForSnapshot || plan.to.toLowerCase() !== current.snapshot.splitter.toLowerCase() || plan.value !== "0") {
            return { kind: "unavailable" };
          }

          // Pre-outbox reservations may have been broadcast before their hash was persisted.
          // They have no nonce identity, so conservatively pause every new relayer send until manual review.
          const legacyActive = await rows(transaction,
            `SELECT fingerprint FROM x402_fee_split_settlements
              WHERE network = $1 AND status IN ('reserved', 'prepared', 'submitted', 'unknown')
                AND (outbox_version IS NULL OR (transaction_hash IS NOT NULL AND total_fee_reserve_raw IS NULL))
              LIMIT 1 FOR UPDATE`,
            [current.snapshot.network],
          );
          if (legacyActive.length > 0) return { kind: "relayer_busy" };

          const active = await rows(transaction,
            `SELECT fingerprint FROM x402_fee_split_settlements
              WHERE transaction_chain_id = $1::numeric
                AND lower(relayer_address) = lower($2)
                AND fingerprint <> $3
                AND status IN ('prepared', 'submitted', 'unknown')
                AND transaction_hash IS NOT NULL
              LIMIT 1 FOR UPDATE`,
            [String(plan.chainId), plan.relayerAddress.toLowerCase(), fingerprint],
          );
          if (active.length > 0) return { kind: "relayer_busy" };

          if (budgetPolicy) {
            const usageRows = await rows<{
              gas_used_wei: unknown;
              unbounded_transaction_count: unknown;
              total_fee_used_wei: unknown;
              unbounded_total_fee_transactions: unknown;
            }>(transaction,
              `SELECT
                 COALESCE(SUM(gas_cost_raw) FILTER (
                   WHERE gas_cost_raw IS NOT NULL
                     AND (status IN ('prepared', 'submitted', 'unknown')
                       OR completed_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'))
                 ), 0)::text AS gas_used_wei,
                 COUNT(*) FILTER (
                   WHERE transaction_hash IS NOT NULL AND gas_cost_raw IS NULL
                     AND (status IN ('prepared', 'submitted', 'unknown')
                       OR completed_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'))
                 )::text AS unbounded_transaction_count,
                 COALESCE(SUM(COALESCE(actual_total_fee_raw, total_fee_reserve_raw)) FILTER (
                   WHERE COALESCE(actual_total_fee_raw, total_fee_reserve_raw) IS NOT NULL
                     AND (status IN ('prepared', 'submitted', 'unknown')
                       OR completed_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'))
                 ), 0)::text AS total_fee_used_wei,
                 COUNT(*) FILTER (
                   WHERE transaction_hash IS NOT NULL
                     AND COALESCE(actual_total_fee_raw, total_fee_reserve_raw) IS NULL
                     AND (status IN ('prepared', 'submitted', 'unknown')
                       OR completed_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'))
                 )::text AS unbounded_total_fee_transactions
               FROM x402_fee_split_settlements
               WHERE network = $1`,
              [current.snapshot.network],
            );
            let gasUsedWei: bigint;
            let unboundedTransactions: bigint;
            let totalFeeUsedWei: bigint;
            let unboundedTotalFeeTransactions: bigint;
            try {
              gasUsedWei = BigInt(String(usageRows[0]?.gas_used_wei ?? "0"));
              unboundedTransactions = BigInt(String(usageRows[0]?.unbounded_transaction_count ?? "0"));
              totalFeeUsedWei = BigInt(String(usageRows[0]?.total_fee_used_wei ?? "0"));
              unboundedTotalFeeTransactions = BigInt(String(usageRows[0]?.unbounded_total_fee_transactions ?? "0"));
            } catch {
              return { kind: "unavailable" };
            }
            if (unboundedTransactions > 0n || gasUsedWei + gasCostWei! > budgetPolicy.maxDailyGasWei) {
              return { kind: "budget_exceeded" };
            }
            if (budgetPolicy.maxDailyTotalFeeWei !== undefined &&
              (unboundedTotalFeeTransactions > 0n || !totalFeeReserveWei ||
                totalFeeUsedWei + totalFeeReserveWei > budgetPolicy.maxDailyTotalFeeWei)) {
              return { kind: "budget_exceeded" };
            }
          }

          const updated = await rows(transaction,
            `UPDATE x402_fee_split_settlements
                SET status = 'prepared', transaction_hash = $3,
                    transaction_chain_id = $4::numeric, relayer_address = $5,
                    relayer_nonce = $6::numeric, transaction_plan = $7::jsonb,
                    encrypted_signed_transaction = $8, gas_cost_raw = $9::numeric,
                    total_fee_reserve_raw = $10::numeric,
                    prepared_at = now(), updated_at = now()
              WHERE fingerprint = $1 AND request_hash = $2 AND status = 'reserved'
                AND outbox_version = 1 AND transaction_hash IS NULL
              RETURNING ${SELECT_COLUMNS}`,
            [fingerprint, requestHash, transactionHash, String(plan.chainId), plan.relayerAddress.toLowerCase(),
              String(plan.nonce), JSON.stringify(plan), input.encryptedSignedTransaction,
              gasCostWei !== undefined && gasCostWei <= MAX_DB_UINT78 ? gasCostWei.toString() : null,
              totalFeeReserveWei?.toString() ?? null],
          );
          const record = updated[0] ? mapRecord(updated[0]) : null;
          return record ? { kind: "prepared", record } : { kind: "unavailable" };
        });
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error &&
          (error as { code?: unknown }).code === "23505") return { kind: "relayer_busy" };
        return { kind: "unavailable" };
      }
    },

    async markSubmitted(input) {
      if (!HASH_64.test(input.fingerprint) || !HASH_64.test(input.requestHash) || !validTransaction(input.transaction)) return false;
      const transactionHash = input.transaction.toLowerCase();
      return sqlClient.begin(async (transaction) => {
        if (input.reconciliationLeaseOwnerToken !== undefined &&
          !await hasLiveReconciliationLease(transaction, input.reconciliationLeaseOwnerToken)) return false;
        const updated = await rows(transaction,
          `UPDATE x402_fee_split_settlements
              SET status = 'submitted', submitted_at = COALESCE(submitted_at, now()), updated_at = now()
            WHERE fingerprint = $1 AND request_hash = $2 AND transaction_hash = $3
              AND status = 'prepared'
            RETURNING id`,
          [input.fingerprint.toLowerCase(), input.requestHash.toLowerCase(), transactionHash],
        );
        if (updated.length === 1) return true;
        const current = await rows(transaction,
          `SELECT status, transaction_hash FROM x402_fee_split_settlements
            WHERE fingerprint = $1 AND request_hash = $2 LIMIT 1`,
          [input.fingerprint.toLowerCase(), input.requestHash.toLowerCase()],
        );
        const row = current[0];
        return Boolean(row && stringValue(row.transaction_hash)?.toLowerCase() === transactionHash &&
          ["submitted", "unknown", "confirmed", "failed"].includes(String(row.status)));
      });
    },

    async markNonceConflict(input) {
      if (!HASH_64.test(input.fingerprint) || !HASH_64.test(input.requestHash) || !validTransaction(input.transaction)) return false;
      const transactionHash = input.transaction.toLowerCase();
      return sqlClient.begin(async (transaction) => {
        if (input.reconciliationLeaseOwnerToken !== undefined &&
          !await hasLiveReconciliationLease(transaction, input.reconciliationLeaseOwnerToken)) return false;
        const updated = await rows(transaction,
          `UPDATE x402_fee_split_settlements
              SET status = 'unknown', result = $4::jsonb, safe_error_code = 'settlement_nonce_conflict',
                  updated_at = now()
            WHERE fingerprint = $1 AND request_hash = $2 AND transaction_hash = $3
              AND status IN ('prepared', 'submitted', 'unknown')
            RETURNING id`,
          [input.fingerprint.toLowerCase(), input.requestHash.toLowerCase(), transactionHash,
            JSON.stringify(persistenceSafeResult(input.result))],
        );
        return updated.length === 1;
      });
    },

    async markPreparationFailed(input) {
      return sqlClient.begin(async (transaction) => {
        const updated = await rows(transaction,
          `UPDATE x402_fee_split_settlements
              SET status = 'failed', result = $3::jsonb, safe_error_code = $4,
                  updated_at = now(), completed_at = now()
            WHERE fingerprint = $1 AND request_hash = $2 AND outbox_version = 1
              AND status = 'reserved' AND transaction_hash IS NULL
            RETURNING id`,
          [input.fingerprint.toLowerCase(), input.requestHash.toLowerCase(),
            JSON.stringify(persistenceSafeResult(input.result)), input.result.errorReason ?? "splitter_preparation_failed"],
        );
        return updated.length === 1;
      });
    },

    async markSimulationFailed(input) {
      return sqlClient.begin(async (transaction) => {
        const updated = await rows(transaction,
          `UPDATE x402_fee_split_settlements
              SET status = 'failed', result = $4::jsonb, safe_error_code = $5,
                  updated_at = now(), completed_at = now()
            WHERE fingerprint = $1 AND request_hash = $2 AND reservation_token = $3
              AND status = 'reserved' AND transaction_hash IS NULL
            RETURNING id`,
          [input.fingerprint, input.requestHash, input.reservationToken,
            JSON.stringify(persistenceSafeResult(input.result)), input.result.errorReason ?? "splitter_simulation_failed"],
        );
        return updated.length === 1;
      });
    },

    async markSubmissionUnknown(input) {
      return sqlClient.begin(async (transaction) => {
        const updated = await rows(transaction,
          `UPDATE x402_fee_split_settlements
              SET status = 'unknown', result = $4::jsonb, safe_error_code = $5,
                  updated_at = now()
            WHERE fingerprint = $1 AND request_hash = $2 AND reservation_token = $3
              AND status = 'reserved' AND transaction_hash IS NULL
            RETURNING id`,
          [input.fingerprint, input.requestHash, input.reservationToken,
            JSON.stringify(persistenceSafeResult(input.result)), input.result.errorReason ?? "settlement_status_unknown"],
        );
        return updated.length === 1;
      });
    },

    async finalize(input) {
      if (!HASH_64.test(input.fingerprint) || !HASH_64.test(input.requestHash) || !validTransaction(input.transaction)) return false;
      if (input.actualFeeBreakdown && !validActualFeeBreakdown(input.actualFeeBreakdown)) return false;
      if (budgetPolicy?.maxDailyTotalFeeWei !== undefined && !validActualFeeBreakdown(input.actualFeeBreakdown)) return false;
      const transactionHash = input.transaction.toLowerCase();
      return sqlClient.begin(async (transaction) => {
        if (input.reconciliationLeaseOwnerToken !== undefined &&
          !await hasLiveReconciliationLease(transaction, input.reconciliationLeaseOwnerToken)) return false;
        const updated = await rows(transaction,
          `UPDATE x402_fee_split_settlements
              SET status = $4, receipt_block_number = $5::numeric, receipt_block_hash = $6,
                  result = $7::jsonb, safe_error_code = $8,
                  actual_l2_fee_raw = $9::numeric, actual_l1_fee_raw = $10::numeric,
                  actual_operator_fee_raw = $11::numeric, actual_total_fee_raw = $12::numeric,
                  encrypted_signed_transaction = NULL,
                  updated_at = now(), completed_at = now()
            WHERE fingerprint = $1 AND request_hash = $2 AND transaction_hash = $3
              AND status IN ('prepared', 'submitted', 'unknown')
            RETURNING id`,
          [input.fingerprint.toLowerCase(), input.requestHash.toLowerCase(), transactionHash,
            input.status, input.receiptBlockNumber ?? null, input.receiptBlockHash?.toLowerCase() ?? null,
            JSON.stringify(persistenceSafeResult(input.result)), input.result.errorReason ?? null,
            input.actualFeeBreakdown?.l2FeeWei ?? null, input.actualFeeBreakdown?.l1FeeWei ?? null,
            input.actualFeeBreakdown?.operatorFeeWei ?? null, input.actualFeeBreakdown?.totalFeeWei ?? null],
        );
        if (updated.length === 1) return true;
        const current = await rows(transaction,
          `SELECT status, transaction_hash FROM x402_fee_split_settlements
            WHERE fingerprint = $1 AND request_hash = $2 LIMIT 1`,
          [input.fingerprint.toLowerCase(), input.requestHash.toLowerCase()],
        );
        return Boolean(current[0] && current[0].status === input.status &&
          stringValue(current[0].transaction_hash)?.toLowerCase() === transactionHash);
      });
    },
  };
}
