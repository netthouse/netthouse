import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import { SPLITTER } from "./fixtures/x402-v2.js";
import type { FeeSplitChainClient } from "../src/x402/v2/contract-adapter.js";
import {
  InMemoryFeeSplitReconciliationLeaseStore,
  type FeeSplitReconciliationLeaseStore,
} from "../src/x402/v2/reconciliation-lease-store.js";
import * as reconciliationModule from "../src/x402/v2/reconciliation.js";
import { startFeeSplitReconciliationWorker } from "../src/x402/v2/reconciliation-worker.js";
import type { FeeSplitSettlementRecord, FeeSplitSettlementStore } from "../src/x402/v2/settlement-store.js";
import { createSignedTransactionCipher } from "../src/x402/v2/signed-transaction-cipher.js";

const CIPHER = createSignedTransactionCipher(`0x${"2".repeat(64)}` as Hex);
const CHAIN: FeeSplitChainClient = {
  simulate: vi.fn(),
  prepare: vi.fn(),
  broadcast: vi.fn(),
  waitForReceipt: vi.fn(),
  lookupBySenderAndNonce: vi.fn(),
  getCurrentBlockNumber: vi.fn(),
  getBlockHash: vi.fn(),
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

function makeWorker(input: {
  store: FeeSplitSettlementStore;
  leaseStore: FeeSplitReconciliationLeaseStore;
  chain?: FeeSplitChainClient;
  requireBaseFinalizedBlock?: boolean;
  onError?: (error: unknown) => void;
}) {
  return startFeeSplitReconciliationWorker({
    store: input.store,
    leaseStore: input.leaseStore,
    chain: input.chain ?? CHAIN,
    transactionCipher: CIPHER,
    splitterAddress: SPLITTER as Address,
    intervalMs: 60_000,
    leaseDurationMs: 300,
    ...(input.requireBaseFinalizedBlock !== undefined
      ? { requireBaseFinalizedBlock: input.requireBaseFinalizedBlock }
      : {}),
    ...(input.onError ? { onError: input.onError } : {}),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fee-split reconciliation worker lease", () => {
  it("allows only the owner to renew or release an in-memory lease", async () => {
    const leases = new InMemoryFeeSplitReconciliationLeaseStore();
    const owner = randomUUID();
    const stranger = randomUUID();

    expect(await leases.tryAcquire({ ownerToken: owner, leaseDurationMs: 300 })).toBe(true);
    expect(await leases.tryAcquire({ ownerToken: stranger, leaseDurationMs: 300 })).toBe(false);
    expect(await leases.renew({ ownerToken: stranger, leaseDurationMs: 300 })).toBe(false);
    expect(await leases.release(stranger)).toBe(false);
    expect(await leases.renew({ ownerToken: owner, leaseDurationMs: 300 })).toBe(true);
    expect(await leases.release(owner)).toBe(true);
    expect(await leases.tryAcquire({ ownerToken: stranger, leaseDurationMs: 300 })).toBe(true);
    expect(await leases.release(stranger)).toBe(true);
  });

  it("passes its random lease owner token to reconciliation settlement mutations", async () => {
    const acquiredTokens: string[] = [];
    const leaseStore: FeeSplitReconciliationLeaseStore = {
      tryAcquire: vi.fn(async ({ ownerToken }) => { acquiredTokens.push(ownerToken); return true; }),
      renew: vi.fn(async () => true),
      release: vi.fn(async () => true),
    };
    const record = {
      fingerprint: "a".repeat(64),
      requestHash: "b".repeat(64),
      status: "submitted",
      transaction: `0x${"c".repeat(64)}` as Hex,
    } as FeeSplitSettlementRecord;
    const touchPending = vi.fn(async () => true);
    const store = {
      listReconciliationCandidates: vi.fn().mockResolvedValue([record]),
      touchPending,
    } as unknown as FeeSplitSettlementStore;
    const chain: FeeSplitChainClient = {
      ...CHAIN,
      waitForReceipt: vi.fn().mockResolvedValue(null),
    };
    const worker = makeWorker({ store, leaseStore, chain });

    try {
      await worker.runOnce();
      expect(acquiredTokens).toHaveLength(1);
      expect(acquiredTokens[0]).toMatch(/^[0-9a-f-]{36}$/i);
      expect(touchPending).toHaveBeenCalledWith(expect.objectContaining({
        fingerprint: record.fingerprint,
        requestHash: record.requestHash,
        reconciliationLeaseOwnerToken: acquiredTokens[0],
      }));
    } finally {
      await worker.stop();
    }
  });

  it("forwards requireBaseFinalizedBlock to reconciliation", async () => {
    const reconcile = vi.spyOn(reconciliationModule, "reconcileFeeSplitSettlements").mockResolvedValue({} as never);
    const store = { listReconciliationCandidates: vi.fn().mockResolvedValue([]) } as unknown as FeeSplitSettlementStore;
    const leaseStore: FeeSplitReconciliationLeaseStore = {
      tryAcquire: vi.fn(async () => true),
      renew: vi.fn(async () => true),
      release: vi.fn(async () => true),
    };
    const worker = makeWorker({ store, leaseStore, requireBaseFinalizedBlock: true });

    try {
      await worker.runOnce();
      expect(reconcile).toHaveBeenCalledWith(expect.objectContaining({ requireBaseFinalizedBlock: true }));
    } finally {
      await worker.stop();
    }
  });

  it("serializes two worker instances sharing a lease and releases it after runOnce", async () => {
    const candidateGate = deferred<FeeSplitSettlementRecord[]>();
    const listReconciliationCandidates = vi.fn(() => candidateGate.promise);
    const store = { listReconciliationCandidates } as unknown as FeeSplitSettlementStore;
    const leases = new InMemoryFeeSplitReconciliationLeaseStore();
    const first = makeWorker({ store, leaseStore: leases });
    const second = makeWorker({ store, leaseStore: leases });

    try {
      const firstRun = first.runOnce();
      await vi.waitFor(() => expect(listReconciliationCandidates).toHaveBeenCalledTimes(1));
      await second.runOnce();
      expect(listReconciliationCandidates).toHaveBeenCalledTimes(1);

      candidateGate.resolve([]);
      await firstRun;
      await second.runOnce();
      expect(listReconciliationCandidates).toHaveBeenCalledTimes(2);
    } finally {
      await first.stop();
      await second.stop();
    }
  });

  it("stops before chain calls when renewal reports lease loss while listing candidates", async () => {
    const candidateGate = deferred<FeeSplitSettlementRecord[]>();
    const listReconciliationCandidates = vi.fn(() => candidateGate.promise);
    const store = { listReconciliationCandidates } as unknown as FeeSplitSettlementStore;
    const leaseStore: FeeSplitReconciliationLeaseStore = {
      tryAcquire: vi.fn(async () => true),
      renew: vi.fn(async () => false),
      release: vi.fn(async () => true),
    };
    const onError = vi.fn();
    const worker = makeWorker({ store, leaseStore, onError });

    try {
      const run = worker.runOnce();
      await vi.waitFor(() => expect(listReconciliationCandidates).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(leaseStore.renew).toHaveBeenCalled());
      candidateGate.resolve([{} as FeeSplitSettlementRecord]);
      await run;

      expect(CHAIN.waitForReceipt).not.toHaveBeenCalled();
      expect(CHAIN.lookupBySenderAndNonce).not.toHaveBeenCalled();
      expect(CHAIN.broadcast).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
      expect(leaseStore.release).toHaveBeenCalledTimes(1);
    } finally {
      await worker.stop();
    }
  });

  it("does not overlap a heartbeat renewal with a pending post-read ownership check", async () => {
    const renewalGate = deferred<boolean>();
    const renew = vi.fn(() => renewalGate.promise);
    const leaseStore: FeeSplitReconciliationLeaseStore = {
      tryAcquire: vi.fn(async () => true),
      renew,
      release: vi.fn(async () => true),
    };
    const record = {
      status: "submitted",
      transaction: `0x${"c".repeat(64)}` as Hex,
    } as FeeSplitSettlementRecord;
    const store = {
      listReconciliationCandidates: vi.fn().mockResolvedValue([record]),
    } as unknown as FeeSplitSettlementStore;
    const waitForReceipt = vi.fn();
    const chain: FeeSplitChainClient = { ...CHAIN, waitForReceipt };
    const worker = makeWorker({ store, leaseStore, chain });

    try {
      const run = worker.runOnce();
      await vi.waitFor(() => expect(renew).toHaveBeenCalledTimes(1));
      // The heartbeat interval elapses while the first DB renewal is still pending.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(renew).toHaveBeenCalledTimes(1);
      renewalGate.resolve(false);
      await run;
      expect(waitForReceipt).not.toHaveBeenCalled();
    } finally {
      renewalGate.resolve(false);
      await worker.stop();
    }
  });

  it("rechecks stop after a pending shouldContinue renewal before starting the next RPC", async () => {
    const renewalGate = deferred<boolean>();
    const renew = vi.fn(() => renewalGate.promise);
    const release = vi.fn(async () => true);
    const leaseStore: FeeSplitReconciliationLeaseStore = {
      tryAcquire: vi.fn(async () => true),
      renew,
      release,
    };
    const record = {
      status: "submitted",
      transaction: `0x${"d".repeat(64)}` as Hex,
    } as FeeSplitSettlementRecord;
    const store = {
      listReconciliationCandidates: vi.fn().mockResolvedValue([record]),
    } as unknown as FeeSplitSettlementStore;
    const waitForReceipt = vi.fn().mockResolvedValue(null);
    const chain: FeeSplitChainClient = { ...CHAIN, waitForReceipt };
    const worker = makeWorker({ store, leaseStore, chain });

    try {
      const activeRun = worker.runOnce();
      await vi.waitFor(() => expect(renew).toHaveBeenCalledTimes(1));
      const stopping = worker.stop();
      renewalGate.resolve(true);
      await Promise.all([activeRun, stopping]);

      expect(waitForReceipt).not.toHaveBeenCalled();
      expect(leaseStore.release).toHaveBeenCalledTimes(1);
    } finally {
      renewalGate.resolve(true);
      await worker.stop();
    }
  });

  it("drains an active RPC and releases its lease before stop() resolves", async () => {
    const receiptGate = deferred<null>();
    const waitForReceipt = vi.fn(() => receiptGate.promise);
    const chain: FeeSplitChainClient = { ...CHAIN, waitForReceipt };
    const record = {
      status: "submitted",
      transaction: `0x${"a".repeat(64)}` as Hex,
    } as FeeSplitSettlementRecord;
    const listReconciliationCandidates = vi.fn().mockResolvedValue([record]);
    const store = { listReconciliationCandidates } as unknown as FeeSplitSettlementStore;
    const leaseStore = new InMemoryFeeSplitReconciliationLeaseStore();
    const worker = makeWorker({ store, leaseStore, chain });

    const activeRun = worker.runOnce();
    await vi.waitFor(() => expect(waitForReceipt).toHaveBeenCalledTimes(1));
    let stopResolved = false;
    const stopping = worker.stop().then(() => { stopResolved = true; });
    await Promise.resolve();
    expect(stopResolved).toBe(false);

    receiptGate.resolve(null);
    await activeRun;
    await stopping;
    await worker.runOnce();
      expect(stopResolved).toBe(true);
      expect(listReconciliationCandidates).toHaveBeenCalledTimes(1);
      expect(await leaseStore.tryAcquire({ ownerToken: randomUUID(), leaseDurationMs: 300 })).toBe(true);
    });

  it("waits for an in-flight heartbeat renewal before release and stop resolution", async () => {
    const candidateGate = deferred<FeeSplitSettlementRecord[]>();
    const renewalGate = deferred<boolean>();
    const listReconciliationCandidates = vi.fn(() => candidateGate.promise);
    const store = { listReconciliationCandidates } as unknown as FeeSplitSettlementStore;
    const releaseGate = deferred<boolean>();
    const renew = vi.fn(() => renewalGate.promise);
    const release = vi.fn(() => releaseGate.promise);
    const leaseStore: FeeSplitReconciliationLeaseStore = {
      tryAcquire: vi.fn(async () => true),
      renew,
      release,
    };
    const worker = makeWorker({ store, leaseStore });

    try {
      const activeRun = worker.runOnce();
      await vi.waitFor(() => expect(listReconciliationCandidates).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(renew).toHaveBeenCalledTimes(1));
      let stopResolved = false;
      const stopping = worker.stop().then(() => { stopResolved = true; });
      candidateGate.resolve([]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(release).not.toHaveBeenCalled();
      expect(stopResolved).toBe(false);
      expect(listReconciliationCandidates).toHaveBeenCalledTimes(1);

      renewalGate.resolve(true);
      await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
      expect(stopResolved).toBe(false);
      releaseGate.resolve(true);
      await activeRun;
      await stopping;
      expect(release).toHaveBeenCalledTimes(1);
      expect(stopResolved).toBe(true);
    } finally {
      candidateGate.resolve([]);
      renewalGate.resolve(true);
      releaseGate.resolve(true);
      await worker.stop();
    }
  });

  it("keeps the heartbeat active during drain and waits for delayed release", async () => {
    const candidateGate = deferred<FeeSplitSettlementRecord[]>();
    const renewalGate = deferred<boolean>();
    const listReconciliationCandidates = vi.fn(() => candidateGate.promise);
    const store = { listReconciliationCandidates } as unknown as FeeSplitSettlementStore;
    const releaseGate = deferred<boolean>();
    const renew = vi.fn().mockImplementationOnce(() => renewalGate.promise).mockResolvedValue(true);
    const release = vi.fn(() => releaseGate.promise);
    const leaseStore: FeeSplitReconciliationLeaseStore = {
      tryAcquire: vi.fn(async () => true),
      renew,
      release,
    };
    const worker = makeWorker({ store, leaseStore });

    try {
      const activeRun = worker.runOnce();
      await vi.waitFor(() => expect(listReconciliationCandidates).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(renew).toHaveBeenCalledTimes(1));
      let stopResolved = false;
      const stopping = worker.stop().then(() => { stopResolved = true; });
      renewalGate.resolve(true);
      await vi.waitFor(() => expect(renew.mock.calls.length).toBeGreaterThanOrEqual(2));
      expect(release).not.toHaveBeenCalled();
      expect(stopResolved).toBe(false);
      expect(listReconciliationCandidates).toHaveBeenCalledTimes(1);

      candidateGate.resolve([]);
      await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
      expect(stopResolved).toBe(false);
      releaseGate.resolve(true);
      await activeRun;
      await stopping;
      expect(release).toHaveBeenCalledTimes(1);
      expect(stopResolved).toBe(true);
    } finally {
      candidateGate.resolve([]);
      renewalGate.resolve(true);
      releaseGate.resolve(true);
      await worker.stop();
    }
  });

  it("stop() halts future runs after an active read completes", async () => {
    const candidateGate = deferred<FeeSplitSettlementRecord[]>();
    const listReconciliationCandidates = vi.fn(() => candidateGate.promise);
    const store = { listReconciliationCandidates } as unknown as FeeSplitSettlementStore;
    const leases = new InMemoryFeeSplitReconciliationLeaseStore();
    const worker = makeWorker({ store, leaseStore: leases });

    const activeRun = worker.runOnce();
    await vi.waitFor(() => expect(listReconciliationCandidates).toHaveBeenCalledTimes(1));
    const stopping = worker.stop();
    candidateGate.resolve([]);
    await activeRun;
    await stopping;
    await worker.runOnce();
    expect(listReconciliationCandidates).toHaveBeenCalledTimes(1);
  });

  it("does not mutate pending state after lease loss during receipt RPC", async () => {
    const receiptGate = deferred<null>();
    let renewal = 0;
    const leaseStore: FeeSplitReconciliationLeaseStore = {
      tryAcquire: vi.fn(async () => true),
      renew: vi.fn(async () => { renewal += 1; return renewal === 1; }),
      release: vi.fn(async () => true),
    };
    const waitForReceipt = vi.fn(() => receiptGate.promise);
    const chain: FeeSplitChainClient = { ...CHAIN, waitForReceipt };
    const record = {
      status: "submitted",
      transaction: `0x${"b".repeat(64)}` as Hex,
    } as FeeSplitSettlementRecord;
    const store = {
      listReconciliationCandidates: vi.fn().mockResolvedValue([record]),
      touchPending: vi.fn(),
      finalize: vi.fn(),
    } as unknown as FeeSplitSettlementStore & { touchPending: ReturnType<typeof vi.fn>; finalize: ReturnType<typeof vi.fn> };
    const worker = makeWorker({ store, leaseStore, chain });

    try {
      const activeRun = worker.runOnce();
      await vi.waitFor(() => expect(waitForReceipt).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(renewal).toBeGreaterThan(1));
      receiptGate.resolve(null);
      await activeRun;

      expect(chain.lookupBySenderAndNonce).not.toHaveBeenCalled();
      expect(store.touchPending).not.toHaveBeenCalled();
      expect(store.finalize).not.toHaveBeenCalled();
    } finally {
      await worker.stop();
    }
  });
});
