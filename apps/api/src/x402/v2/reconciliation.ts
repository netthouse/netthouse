import { decodeEventLog, keccak256, type Address, type Hex, type Log } from "viem";
import type { SettleResponse } from "@x402/core/types";
import { sameAddress } from "./fee-split-quote.js";
import {
  NETTHOUSE_FEE_SPLITTER_ABI,
  type FeeSplitChainClient,
  type SplitterReceipt,
} from "./contract-adapter.js";
import type {
  FeeSplitActualFeeBreakdown,
  FeeSplitSettlementRecord,
  FeeSplitSettlementStore,
} from "./settlement-store.js";
import type { SignedTransactionCipher } from "./signed-transaction-cipher.js";
import { matchesFeeSplitTransactionPlan } from "./sender-nonce-lookup.js";
import { verifyFeeSplitReceiptFinality } from "./receipt-finality.js";

export interface FeeSplitReconciliationSummary {
  scanned: number;
  confirmed: number;
  failed: number;
  pending: number;
  unknown: number;
  storageConflicts: number;
  lookupFound: number;
  lookupNotFound: number;
  lookupUnsupported: number;
  lookupErrors: number;
  nonceConflicts: number;
  awaitingConfirmations: number;
  reorgs: number;
  finalityErrors: number;
  stateInconsistencies: number;
  feeAccountingErrors: number;
}

function hasExpectedStoredSplit(
  logs: readonly Log[],
  record: FeeSplitSettlementRecord,
  splitterAddress: Address,
): boolean {
  const expected = record.snapshot;
  const fee = (BigInt(expected.gross) * BigInt(expected.feeBps)) / 10_000n;
  for (const log of logs) {
    if (!sameAddress(log.address, splitterAddress)) continue;
    try {
      const decoded = decodeEventLog({
        abi: NETTHOUSE_FEE_SPLITTER_ABI,
        data: log.data,
        topics: log.topics,
        strict: true,
      });
      if (decoded.eventName !== "PaymentSplit") continue;
      const args = decoded.args;
      if (
        sameAddress(args.payer, expected.payer) &&
        sameAddress(args.seller, expected.seller) &&
        sameAddress(args.feeRecipient, expected.feeRecipient) &&
        sameAddress(args.token, expected.token) &&
        args.gross === BigInt(expected.gross) &&
        args.fee === fee &&
        args.sellerNet === BigInt(expected.gross) - fee &&
        args.quoteId.toLowerCase() === expected.quoteId.toLowerCase() &&
        args.resourceHash.toLowerCase() === expected.resourceHash.toLowerCase() &&
        args.policyHash.toLowerCase() === expected.policyHash.toLowerCase()
      ) return true;
    } catch {
      // Unrelated/malformed logs do not satisfy settlement proof.
    }
  }
  return false;
}

function terminalResponse(
  record: FeeSplitSettlementRecord,
  transaction: Hex,
  success: boolean,
  reason?: string,
): SettleResponse {
  return {
    success,
    transaction,
    network: record.snapshot.network as `${string}:${string}`,
    payer: record.snapshot.payer as Address,
    amount: record.snapshot.gross,
    ...(reason ? { errorReason: reason, errorMessage: "Settlement could not be verified" } : {}),
    ...(success ? {
      extra: {
        assetTransferMethod: "netthouse-fee-split",
        quoteId: record.snapshot.quoteId,
        token: record.snapshot.token,
        seller: record.snapshot.seller,
        feeRecipient: record.snapshot.feeRecipient,
        gross: record.snapshot.gross,
        fee: ((BigInt(record.snapshot.gross) * BigInt(record.snapshot.feeBps)) / 10_000n).toString(),
        sellerNet: (BigInt(record.snapshot.gross) - (BigInt(record.snapshot.gross) * BigInt(record.snapshot.feeBps)) / 10_000n).toString(),
        feeBps: record.snapshot.feeBps,
        resourceHash: record.snapshot.resourceHash,
        policyHash: record.snapshot.policyHash,
      },
    } : {}),
  };
}

async function retainPendingObservation(
  store: FeeSplitSettlementStore,
  record: FeeSplitSettlementRecord,
  shouldContinue: () => boolean | Promise<boolean>,
  reconciliationLeaseOwnerToken?: string,
): Promise<boolean> {
  if (!record.transaction || !(await shouldContinue())) return true;
  try {
    return await store.touchPending({
      fingerprint: record.fingerprint,
      requestHash: record.requestHash,
      transaction: record.transaction,
      ...(reconciliationLeaseOwnerToken !== undefined ? { reconciliationLeaseOwnerToken } : {}),
    });
  } catch {
    return false;
  }
}

async function touchTerminalAudit(
  store: FeeSplitSettlementStore,
  record: FeeSplitSettlementRecord,
  reconciliationLeaseOwnerToken?: string,
): Promise<boolean> {
  if (!record.transaction || record.receiptBlockNumber === undefined || record.receiptBlockHash === undefined) return false;
  try {
    return await store.touchTerminalAudit({
      fingerprint: record.fingerprint,
      requestHash: record.requestHash,
      transaction: record.transaction,
      receiptBlockNumber: record.receiptBlockNumber,
      receiptBlockHash: record.receiptBlockHash,
      ...(reconciliationLeaseOwnerToken !== undefined ? { reconciliationLeaseOwnerToken } : {}),
    });
  } catch {
    return false;
  }
}

async function markTerminalReviewRequired(
  store: FeeSplitSettlementStore,
  record: FeeSplitSettlementRecord,
  reconciliationLeaseOwnerToken?: string,
): Promise<boolean> {
  if (!record.transaction || record.receiptBlockNumber === undefined || record.receiptBlockHash === undefined) return false;
  try {
    return await store.markTerminalReviewRequired({
      fingerprint: record.fingerprint,
      requestHash: record.requestHash,
      transaction: record.transaction,
      receiptBlockNumber: record.receiptBlockNumber,
      receiptBlockHash: record.receiptBlockHash,
      ...(reconciliationLeaseOwnerToken !== undefined ? { reconciliationLeaseOwnerToken } : {}),
    });
  } catch {
    return false;
  }
}

function nonceConflictResponse(record: FeeSplitSettlementRecord, conflictingHash: Hex): SettleResponse {
  const plan = record.transactionPlan;
  if (!plan) throw new Error("Cannot record a nonce conflict without a transaction plan");
  return {
    success: false,
    transaction: record.transaction ?? "",
    network: record.snapshot.network as `${string}:${string}`,
    payer: record.snapshot.payer as Address,
    amount: record.snapshot.gross,
    errorReason: "settlement_nonce_conflict",
    errorMessage: "A different transaction uses the relayer nonce; automatic recovery is blocked for manual review",
    extra: {
      conflictingTransactionHash: conflictingHash,
      relayerAddress: plan.relayerAddress,
      nonce: String(plan.nonce),
    },
  };
}

async function replayExactPreparedBytes(input: {
  store: FeeSplitSettlementStore;
  chain: FeeSplitChainClient;
  transactionCipher: SignedTransactionCipher;
  record: FeeSplitSettlementRecord;
  shouldContinue: () => boolean | Promise<boolean>;
  reconciliationLeaseOwnerToken?: string;
}): Promise<"submitted" | "unchanged" | "storage_conflict" | "lease_lost"> {
  const { record } = input;
  if (record.status !== "prepared" || !record.transaction || !record.encryptedSignedTransaction) return "unchanged";
  if (!(await input.shouldContinue())) return "lease_lost";
  let markAttempted = false;
  try {
    const serializedTransaction = input.transactionCipher.decrypt(record.encryptedSignedTransaction);
    if (keccak256(serializedTransaction).toLowerCase() !== record.transaction.toLowerCase()) return "unchanged";
    if (!(await input.shouldContinue())) return "lease_lost";
    const broadcastHash = await input.chain.broadcast(serializedTransaction);
    if (broadcastHash.toLowerCase() !== record.transaction.toLowerCase()) return "unchanged";
    markAttempted = true;
    if (!(await input.shouldContinue())) return "lease_lost";
    return await input.store.markSubmitted({
      fingerprint: record.fingerprint,
      requestHash: record.requestHash,
      transaction: record.transaction,
      ...(input.reconciliationLeaseOwnerToken !== undefined
        ? { reconciliationLeaseOwnerToken: input.reconciliationLeaseOwnerToken }
        : {}),
    }) ? "submitted" : "storage_conflict";
  } catch {
    // Keep the prepared outbox row intact; retries can only use these same signed bytes.
    return markAttempted ? "storage_conflict" : "unchanged";
  }
}

/**
 * Reconcile persisted hashes. Sender+nonce results are endpoint-local observations, not proof of
 * absence. A provider not-found can only permit replay of the exact prepared bytes; unsupported,
 * provider errors, and mismatched transactions stop automatic recovery. Hashless rows stay manual-review-only.
 */
export async function reconcileFeeSplitSettlements(input: {
  store: FeeSplitSettlementStore;
  chain: FeeSplitChainClient;
  transactionCipher: SignedTransactionCipher;
  splitterAddress: Address;
  batchSize?: number;
  receiptTimeoutMs?: number;
  confirmationsRequired?: number;
  finalityTimeoutMs?: number;
  requireBaseFinalizedBlock?: boolean;
  reconciliationLeaseOwnerToken?: string;
  shouldContinue?: () => boolean | Promise<boolean>;
}): Promise<FeeSplitReconciliationSummary> {
  const batchSize = input.batchSize ?? 100;
  const timeoutMs = input.receiptTimeoutMs ?? 5_000;
  const confirmationsRequired = input.confirmationsRequired ?? 1;
  const finalityTimeoutMs = input.finalityTimeoutMs ?? timeoutMs;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 500) throw new TypeError("Invalid reconciliation batch size");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new TypeError("Invalid receipt timeout");
  if (!Number.isSafeInteger(confirmationsRequired) || confirmationsRequired < 1 || confirmationsRequired > 100_000) {
    throw new TypeError("Invalid reconciliation confirmation depth");
  }
  if (!Number.isSafeInteger(finalityTimeoutMs) || finalityTimeoutMs < 1 || finalityTimeoutMs > 120_000) {
    throw new TypeError("Invalid reconciliation finality RPC timeout");
  }

  const candidates = await input.store.listReconciliationCandidates(batchSize);
  const summary: FeeSplitReconciliationSummary = {
    scanned: 0,
    confirmed: 0,
    failed: 0,
    pending: 0,
    unknown: 0,
    storageConflicts: 0,
    lookupFound: 0,
    lookupNotFound: 0,
    lookupUnsupported: 0,
    lookupErrors: 0,
    nonceConflicts: 0,
    awaitingConfirmations: 0,
    reorgs: 0,
    finalityErrors: 0,
    stateInconsistencies: 0,
    feeAccountingErrors: 0,
  };

  candidateLoop: for (const record of candidates) {
    if (input.shouldContinue && !(await input.shouldContinue())) break;
    summary.scanned += 1;
    if (record.status === "reserved" && record.transaction) {
      summary.unknown += 1;
      summary.stateInconsistencies += 1;
      continue;
    }
    if (record.status === "confirmed" || record.status === "failed") {
      if (!record.transaction || record.receiptBlockNumber === undefined || !record.receiptBlockHash ||
        !/^0x[a-f0-9]{64}$/i.test(record.transaction) ||
        !/^(0|[1-9][0-9]*)$/.test(record.receiptBlockNumber) ||
        !/^0x[a-f0-9]{64}$/i.test(record.receiptBlockHash)) {
        summary.unknown += 1;
        summary.stateInconsistencies += 1;
        continue;
      }

      let canonicalBlockHash: Hex | null = null;
      let canonicalVerified = false;
      let providerError = false;
      if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
      try {
        canonicalBlockHash = await input.chain.getBlockHash(BigInt(record.receiptBlockNumber));
        canonicalVerified = canonicalBlockHash !== null && /^0x[a-f0-9]{64}$/i.test(canonicalBlockHash);
        if (!canonicalVerified) providerError = true;
      } catch {
        providerError = true;
      }

      let receipt: SplitterReceipt | null = null;
      if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
      try {
        receipt = await input.chain.waitForReceipt(record.transaction, timeoutMs);
      } catch {
        providerError = true;
      }
      if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;

      const canonicalMismatch = canonicalVerified &&
        canonicalBlockHash!.toLowerCase() !== record.receiptBlockHash.toLowerCase();
      const receiptLocationMismatch = receipt !== null && (
        (typeof receipt.blockNumber === "bigint" && receipt.blockNumber.toString() !== record.receiptBlockNumber) ||
        (typeof receipt.blockHash === "string" && /^0x[a-f0-9]{64}$/i.test(receipt.blockHash) &&
          receipt.blockHash.toLowerCase() !== record.receiptBlockHash.toLowerCase())
      );
      if (canonicalMismatch || receiptLocationMismatch) {
        if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
        if (!await markTerminalReviewRequired(input.store, record, input.reconciliationLeaseOwnerToken)) {
          summary.storageConflicts += 1;
        }
        summary.unknown += 1;
        summary.reorgs += 1;
        continue;
      }

      const receiptLocationVerified = receipt !== null && typeof receipt.blockNumber === "bigint" &&
        typeof receipt.blockHash === "string" && /^0x[a-f0-9]{64}$/i.test(receipt.blockHash) &&
        receipt.blockNumber.toString() === record.receiptBlockNumber &&
        receipt.blockHash.toLowerCase() === record.receiptBlockHash.toLowerCase();
      if (!canonicalVerified || !receiptLocationVerified || receipt === null) {
        if (providerError) summary.finalityErrors += 1;
        if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
        if (!await touchTerminalAudit(input.store, record, input.reconciliationLeaseOwnerToken)) {
          summary.storageConflicts += 1;
        }
        continue;
      }

      const requireBaseFinalizedBlock = input.requireBaseFinalizedBlock === true &&
        record.snapshot.network === "eip155:8453";
      const terminalFinality = await verifyFeeSplitReceiptFinality({
        reader: input.chain,
        receipt,
        confirmationsRequired,
        timeoutMs: finalityTimeoutMs,
        ...(requireBaseFinalizedBlock ? { requireFinalizedBlock: true } : {}),
      });
      if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
      if (terminalFinality.status === "reorged" || terminalFinality.status === "invalid_receipt" ||
        (terminalFinality.status === "awaiting_confirmations" && requireBaseFinalizedBlock)) {
        if (terminalFinality.status === "awaiting_confirmations") summary.awaitingConfirmations += 1;
        if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
        if (!await markTerminalReviewRequired(input.store, record, input.reconciliationLeaseOwnerToken)) {
          summary.storageConflicts += 1;
        }
        summary.unknown += 1;
        if (terminalFinality.status === "reorged") summary.reorgs += 1;
        continue;
      }
      if (terminalFinality.status === "provider_error") {
        summary.finalityErrors += 1;
        if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
        if (!await touchTerminalAudit(input.store, record, input.reconciliationLeaseOwnerToken)) {
          summary.storageConflicts += 1;
        }
        continue;
      }
      if (terminalFinality.status === "awaiting_confirmations") {
        summary.awaitingConfirmations += 1;
        continue;
      }

      if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
      if (!await touchTerminalAudit(input.store, record, input.reconciliationLeaseOwnerToken)) {
        summary.storageConflicts += 1;
      }
      continue;
    }
    if (!record.transaction) {
      summary.unknown += 1;
      continue;
    }
    let receipt: SplitterReceipt | null;
    try {
      receipt = await input.chain.waitForReceipt(record.transaction, timeoutMs);
    } catch {
      if (input.shouldContinue && !(await input.shouldContinue())) break;
      summary.pending += 1;
      if (!(await retainPendingObservation(input.store, record, () => input.shouldContinue?.() ?? true,
        input.reconciliationLeaseOwnerToken))) summary.storageConflicts += 1;
      continue;
    }
    if (input.shouldContinue && !(await input.shouldContinue())) break;
    if (!receipt) {
      if (record.transactionPlan) {
        if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
        let lookup: Awaited<ReturnType<FeeSplitChainClient["lookupBySenderAndNonce"]>>;
        try {
          lookup = await input.chain.lookupBySenderAndNonce(
            record.transactionPlan.relayerAddress as Address,
            record.transactionPlan.nonce,
          );
        } catch {
          lookup = { status: "provider_error" };
        }
        if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
        switch (lookup.status) {
          case "found": {
            summary.lookupFound += 1;
            if (!matchesFeeSplitTransactionPlan(lookup.transaction, record.transaction, record.transactionPlan)) {
              summary.nonceConflicts += 1;
              if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
              try {
                const persisted = await input.store.markNonceConflict({
                  fingerprint: record.fingerprint,
                  requestHash: record.requestHash,
                  transaction: record.transaction,
                  result: nonceConflictResponse(record, lookup.transaction.hash),
                  ...(input.reconciliationLeaseOwnerToken !== undefined
                    ? { reconciliationLeaseOwnerToken: input.reconciliationLeaseOwnerToken }
                    : {}),
                });
                if (!persisted) summary.storageConflicts += 1;
              } catch {
                summary.storageConflicts += 1;
              }
            } else {
              if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
              try {
                if (!(await input.store.markSubmitted({
                  fingerprint: record.fingerprint,
                  requestHash: record.requestHash,
                  transaction: record.transaction,
                  ...(input.reconciliationLeaseOwnerToken !== undefined
                    ? { reconciliationLeaseOwnerToken: input.reconciliationLeaseOwnerToken }
                    : {}),
                }))) summary.storageConflicts += 1;
              } catch {
                summary.storageConflicts += 1;
              }
            }
            break;
          }
          case "not_found": {
            summary.lookupNotFound += 1;
            if (record.status === "prepared" && record.encryptedSignedTransaction) {
              const replay = await replayExactPreparedBytes({
                store: input.store,
                chain: input.chain,
                transactionCipher: input.transactionCipher,
                record,
                shouldContinue: () => input.shouldContinue?.() ?? true,
                ...(input.reconciliationLeaseOwnerToken !== undefined
                  ? { reconciliationLeaseOwnerToken: input.reconciliationLeaseOwnerToken }
                  : {}),
              });
              if (replay === "lease_lost") break candidateLoop;
              if (replay === "storage_conflict") summary.storageConflicts += 1;
            }
            break;
          }
          case "unsupported":
            summary.lookupUnsupported += 1;
            break;
          case "provider_error":
            summary.lookupErrors += 1;
            break;
        }
      }
      summary.pending += 1;
      if (!(await retainPendingObservation(input.store, record, () => input.shouldContinue?.() ?? true,
        input.reconciliationLeaseOwnerToken))) summary.storageConflicts += 1;
      continue;
    }

    const finality = await verifyFeeSplitReceiptFinality({
      reader: input.chain,
      receipt,
      confirmationsRequired,
      timeoutMs: finalityTimeoutMs,
      ...(input.requireBaseFinalizedBlock === true && record.snapshot.network === "eip155:8453"
        ? { requireFinalizedBlock: true }
        : {}),
    });
    if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
    if (finality.status !== "finalized") {
      summary.pending += 1;
      if (finality.status === "awaiting_confirmations") summary.awaitingConfirmations += 1;
      else if (finality.status === "reorged") summary.reorgs += 1;
      else summary.finalityErrors += 1;
      if (!(await retainPendingObservation(input.store, record, () => input.shouldContinue?.() ?? true,
        input.reconciliationLeaseOwnerToken))) summary.storageConflicts += 1;
      continue;
    }

    const success = receipt.status === "success" && hasExpectedStoredSplit(receipt.logs, record, input.splitterAddress);
    let actualFeeBreakdown: FeeSplitActualFeeBreakdown | undefined;
    if (record.snapshot.network === "eip155:8453") {
      try {
        if (!input.chain.getActualBaseFeeBreakdown) throw new Error("Base actual-fee reader is unavailable");
        actualFeeBreakdown = await input.chain.getActualBaseFeeBreakdown(receipt);
      } catch {
        summary.pending += 1;
        summary.feeAccountingErrors += 1;
        if (!(await retainPendingObservation(input.store, record, () => input.shouldContinue?.() ?? true,
          input.reconciliationLeaseOwnerToken))) {
          summary.storageConflicts += 1;
        }
        continue;
      }
    }
    const status = success ? "confirmed" : "failed";
    const error = receipt.status === "reverted"
      ? "splitter_transaction_reverted"
      : success ? undefined : "splitter_event_mismatch";
    const response = terminalResponse(record, record.transaction, success, error);
    let finalized = false;
    if (input.shouldContinue && !(await input.shouldContinue())) break candidateLoop;
    try {
      finalized = await input.store.finalize({
        fingerprint: record.fingerprint,
        requestHash: record.requestHash,
        transaction: record.transaction,
        ...(input.reconciliationLeaseOwnerToken !== undefined
          ? { reconciliationLeaseOwnerToken: input.reconciliationLeaseOwnerToken }
          : {}),
        ...(receipt.blockNumber !== undefined ? { receiptBlockNumber: receipt.blockNumber.toString() } : {}),
        ...(receipt.blockHash !== undefined ? { receiptBlockHash: receipt.blockHash } : {}),
        ...(actualFeeBreakdown ? { actualFeeBreakdown } : {}),
        status,
        result: response,
      });
    } catch {
      finalized = false;
    }
    if (!finalized) {
      summary.storageConflicts += 1;
      continue;
    }
    if (success) summary.confirmed += 1;
    else summary.failed += 1;
  }
  return summary;
}
