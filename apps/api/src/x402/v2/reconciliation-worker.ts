import { randomUUID } from "node:crypto";
import type { Address } from "viem";
import type { FeeSplitChainClient } from "./contract-adapter.js";
import { reconcileFeeSplitSettlements } from "./reconciliation.js";
import type { FeeSplitReconciliationLeaseStore } from "./reconciliation-lease-store.js";
import type { FeeSplitSettlementStore } from "./settlement-store.js";
import type { SignedTransactionCipher } from "./signed-transaction-cipher.js";

export function startFeeSplitReconciliationWorker(input: {
  store: FeeSplitSettlementStore;
  leaseStore: FeeSplitReconciliationLeaseStore;
  chain: FeeSplitChainClient;
  transactionCipher: SignedTransactionCipher;
  splitterAddress: Address;
  intervalMs?: number;
  batchSize?: number;
  leaseDurationMs?: number;
  confirmationsRequired?: number;
  finalityTimeoutMs?: number;
  requireBaseFinalizedBlock?: boolean;
  onError?: (error: unknown) => void;
}): { stop(): Promise<void>; runOnce(): Promise<void> } {
  const intervalMs = input.intervalMs ?? 5_000;
  const batchSize = input.batchSize ?? 100;
  const leaseDurationMs = input.leaseDurationMs ?? 30_000;
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 250) throw new TypeError("Invalid reconciliation interval");
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 500) throw new TypeError("Invalid reconciliation batch size");
  if (!Number.isSafeInteger(leaseDurationMs) || leaseDurationMs < 250 || leaseDurationMs > 120_000) {
    throw new TypeError("Invalid reconciliation lease duration");
  }

  const ownerToken = randomUUID();
  const heartbeatMs = Math.max(50, Math.floor(leaseDurationMs / 3));
  let running = false;
  let stopped = false;
  let activeRun: Promise<void> | undefined;
  const reportError = (error: unknown) => {
    try {
      input.onError?.(error);
    } catch {
      // A reporting failure must not reject the timer callback or bypass lease cleanup.
    }
  };

  const executeRun = async () => {
    let leaseAcquired = false;
    let leaseValid = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let renewalInFlight: Promise<boolean> | undefined;
    try {
      leaseAcquired = await input.leaseStore.tryAcquire({ ownerToken, leaseDurationMs });
      if (!leaseAcquired) return;
      leaseValid = true;
      const renewLease = async (): Promise<boolean> => {
        if (!leaseValid) return false;
        if (!renewalInFlight) {
          renewalInFlight = (async () => {
            try {
              const renewed = await input.leaseStore.renew({ ownerToken, leaseDurationMs });
              if (!renewed) leaseValid = false;
              return renewed && leaseValid;
            } catch (error) {
              leaseValid = false;
              reportError(error);
              return false;
            }
          })();
        }
        const renewal = renewalInFlight;
        try {
          const renewed = await renewal;
          return renewed && leaseValid;
        } finally {
          if (renewalInFlight === renewal) renewalInFlight = undefined;
        }
      };
      heartbeat = setInterval(() => {
        void renewLease();
      }, heartbeatMs);
      heartbeat.unref?.();

      await reconcileFeeSplitSettlements({
        store: input.store,
        chain: input.chain,
        transactionCipher: input.transactionCipher,
        splitterAddress: input.splitterAddress,
        batchSize,
        reconciliationLeaseOwnerToken: ownerToken,
        shouldContinue: async () => {
          if (stopped) return false;
          const renewed = await renewLease();
          return renewed && !stopped;
        },
        ...(input.confirmationsRequired !== undefined ? { confirmationsRequired: input.confirmationsRequired } : {}),
        ...(input.finalityTimeoutMs !== undefined ? { finalityTimeoutMs: input.finalityTimeoutMs } : {}),
        ...(input.requireBaseFinalizedBlock !== undefined
          ? { requireBaseFinalizedBlock: input.requireBaseFinalizedBlock }
          : {}),
      });
    } catch (error) {
      reportError(error);
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      leaseValid = false;
      const pendingRenewal = renewalInFlight;
      if (pendingRenewal) await pendingRenewal;
      if (leaseAcquired) {
        try {
          await input.leaseStore.release(ownerToken);
        } catch (error) {
          reportError(error);
        }
      }
    }
  };

  const runOnce = (): Promise<void> => {
    if (running || stopped) return Promise.resolve();
    running = true;
    const execution = executeRun();
    const tracked = execution.then(
      () => {
        running = false;
        if (activeRun === tracked) activeRun = undefined;
      },
      (error: unknown) => {
        running = false;
        if (activeRun === tracked) activeRun = undefined;
        throw error;
      },
    );
    activeRun = tracked;
    return tracked;
  };

  const timer = setInterval(() => { void runOnce(); }, intervalMs);
  timer.unref?.();
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
      return activeRun ?? Promise.resolve();
    },
    runOnce,
  };
}
