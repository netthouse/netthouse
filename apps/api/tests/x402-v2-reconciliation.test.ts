import { describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, keccak256, type Hex, type Log } from "viem";
import { hashFeeQuote, makeAuthorizationNonce } from "@netthouse/sdk/x402-v2";
import {
  BUYER_ACCOUNT,
  FEE_RECIPIENT_ACCOUNT,
  NETWORK,
  SELLER_ACCOUNT,
  SPLITTER,
  ASSET,
  makeFeeQuoteEnvelope,
} from "./fixtures/x402-v2.js";
import {
  NETTHOUSE_FEE_SPLITTER_ABI,
  type FeeSplitChainClient,
  type FeeSplitTransactionPlan,
  type SplitterReceipt,
} from "../src/x402/v2/contract-adapter.js";
import {
  InMemoryFeeSplitSettlementStore,
  type FeeSplitSettlementRecord,
  type FeeSplitSettlementStore,
} from "../src/x402/v2/settlement-store.js";
import { reconcileFeeSplitSettlements } from "../src/x402/v2/reconciliation.js";
import type { FeeSplitObservedTransaction } from "../src/x402/v2/sender-nonce-lookup.js";
import { createSignedTransactionCipher } from "../src/x402/v2/signed-transaction-cipher.js";
import type { FeeSplitCall } from "../src/x402/v2/fee-split-facilitator.js";

const SERIALIZED_TRANSACTION = "0xabcdef0123456789" as Hex;
const TX_HASH = keccak256(SERIALIZED_TRANSACTION);
const BLOCK_HASH = `0x${"e".repeat(64)}` as Hex;
const LEASE_OWNER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LEASE_OWNER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CIPHER = createSignedTransactionCipher(`0x${"2".repeat(64)}` as Hex);
const FINALITY_READER = {
  getCurrentBlockNumber: async () => 1_000n,
  getBlockHash: async (_blockNumber: bigint) => BLOCK_HASH,
};

async function makeCall(): Promise<FeeSplitCall> {
  const envelope = await makeFeeQuoteEnvelope();
  const quoteId = hashFeeQuote(envelope.quote);
  return {
    network: NETWORK,
    quote: envelope.quote,
    quoteId,
    quoteSignature: envelope.quoteSignature as Hex,
    authorization: {
      from: BUYER_ACCOUNT.address,
      to: SPLITTER,
      value: envelope.quote.gross,
      validAfter: "100",
      validBefore: String(Number(envelope.quote.expiry) - 1),
      nonce: makeAuthorizationNonce(quoteId),
    },
    buyerSignature: `0x${"b".repeat(130)}` as Hex,
  };
}

function transactionPlan(call: FeeSplitCall): FeeSplitTransactionPlan {
  return {
    chainId: Number(call.quote.chainId),
    relayerAddress: BUYER_ACCOUNT.address.toLowerCase(),
    nonce: 2,
    to: SPLITTER.toLowerCase(),
    value: "0",
    dataHash: keccak256("0x1234"),
    gas: "500000",
    type: "eip1559",
    maxFeePerGas: "1000000000",
    maxPriorityFeePerGas: "100000000",
  };
}

function observedTransaction(call: FeeSplitCall, overrides: Partial<FeeSplitObservedTransaction> = {}): FeeSplitObservedTransaction {
  return {
    hash: TX_HASH,
    chainId: Number(call.quote.chainId),
    from: BUYER_ACCOUNT.address,
    nonce: 2,
    to: SPLITTER,
    value: 0n,
    input: "0x1234",
    ...overrides,
  };
}

function receiptFor(call: FeeSplitCall, overrides: Partial<{
  payer: string;
  seller: string;
  gross: bigint;
  fee: bigint;
  policyHash: Hex;
}> = {}): SplitterReceipt {
  const fee = (BigInt(call.quote.gross) * BigInt(call.quote.feeBps)) / 10_000n;
  const gross = overrides.gross ?? BigInt(call.quote.gross);
  const actualFee = overrides.fee ?? fee;
  const topics = encodeEventTopics({
    abi: NETTHOUSE_FEE_SPLITTER_ABI,
    eventName: "PaymentSplit",
    args: {
      payer: (overrides.payer ?? BUYER_ACCOUNT.address) as `0x${string}`,
      seller: (overrides.seller ?? SELLER_ACCOUNT.address) as `0x${string}`,
      feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
    },
  });
  const data = encodeAbiParameters(
    [
      { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" },
      { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" },
    ],
    [
      ASSET,
      gross,
      actualFee,
      gross - actualFee,
      call.quoteId,
      call.quote.resourceHash as Hex,
      overrides.policyHash ?? call.quote.policyHash as Hex,
    ],
  );
  return {
    status: "success",
    logs: [{ address: SPLITTER, data, topics } as unknown as Log],
    blockNumber: 123n,
    blockHash: BLOCK_HASH,
  };
}

async function reservePrepared(store: InMemoryFeeSplitSettlementStore, call: FeeSplitCall) {
  const reservation = await store.reserve(call);
  if (reservation.kind !== "reserved") throw new Error("Expected a fresh reservation");
  const result = await store.markPrepared({
    fingerprint: reservation.record.fingerprint,
    requestHash: reservation.record.requestHash,
    transaction: TX_HASH,
    transactionPlan: transactionPlan(call),
    encryptedSignedTransaction: CIPHER.encrypt(SERIALIZED_TRANSACTION),
  });
  if (result.kind !== "prepared") throw new Error("Could not persist prepared outbox");
  return reservation.record;
}

async function reserveSubmitted(store: InMemoryFeeSplitSettlementStore, call: FeeSplitCall) {
  const record = await reservePrepared(store, call);
  if (!await store.markSubmitted({
    fingerprint: record.fingerprint,
    requestHash: record.requestHash,
    transaction: TX_HASH,
  })) throw new Error("Could not mark submitted");
  return record;
}

async function terminalRecord(call: FeeSplitCall, status: "confirmed" | "failed" = "confirmed") {
  const store = new InMemoryFeeSplitSettlementStore();
  const submitted = await reserveSubmitted(store, call);
  return {
    ...submitted,
    status,
    transaction: TX_HASH,
    receiptBlockNumber: "123",
    receiptBlockHash: BLOCK_HASH,
  };
}

function terminalStore(record: FeeSplitSettlementRecord) {
  const touchTerminalAudit = vi.fn(async () => true);
  const markTerminalReviewRequired = vi.fn(async () => true);
  const store = {
    listReconciliationCandidates: vi.fn().mockResolvedValue([record]),
    touchTerminalAudit,
    markTerminalReviewRequired,
  } as unknown as FeeSplitSettlementStore;
  return { store, touchTerminalAudit, markTerminalReviewRequired };
}

describe("fee-split durable reconciliation", () => {
  it("rejects stale lease-owner mutations in the in-memory store", async () => {
    const call = await makeCall();
    let activeLeaseOwner = LEASE_OWNER_A;
    const store = new InMemoryFeeSplitSettlementStore((ownerToken) => ownerToken === activeLeaseOwner);
    const prepared = await reservePrepared(store, call);
    activeLeaseOwner = LEASE_OWNER_B;

    expect(await store.markSubmitted({
      fingerprint: prepared.fingerprint,
      requestHash: prepared.requestHash,
      transaction: TX_HASH,
      reconciliationLeaseOwnerToken: LEASE_OWNER_A,
    })).toBe(false);
    expect(await store.markSubmitted({
      fingerprint: prepared.fingerprint,
      requestHash: prepared.requestHash,
      transaction: TX_HASH,
      reconciliationLeaseOwnerToken: LEASE_OWNER_B,
    })).toBe(true);
    expect(await store.touchPending({
      fingerprint: prepared.fingerprint,
      requestHash: prepared.requestHash,
      transaction: TX_HASH,
      reconciliationLeaseOwnerToken: LEASE_OWNER_A,
    })).toBe(false);
    expect(await store.touchPending({
      fingerprint: prepared.fingerprint,
      requestHash: prepared.requestHash,
      transaction: TX_HASH,
      reconciliationLeaseOwnerToken: LEASE_OWNER_B,
    })).toBe(true);

    const result = {
      success: true as const,
      transaction: TX_HASH,
      network: call.network,
      payer: call.authorization.from,
      amount: call.quote.gross,
    };
    const finalization = {
      fingerprint: prepared.fingerprint,
      requestHash: prepared.requestHash,
      transaction: TX_HASH,
      receiptBlockNumber: "123",
      receiptBlockHash: BLOCK_HASH,
      status: "confirmed" as const,
      result,
    };
    expect(await store.finalize({ ...finalization, reconciliationLeaseOwnerToken: LEASE_OWNER_A })).toBe(false);
    expect(await store.finalize({ ...finalization, reconciliationLeaseOwnerToken: LEASE_OWNER_B })).toBe(true);

    const auditInput = {
      fingerprint: prepared.fingerprint,
      requestHash: prepared.requestHash,
      transaction: TX_HASH,
      receiptBlockNumber: "123",
      receiptBlockHash: BLOCK_HASH,
    };
    expect(await store.touchTerminalAudit({ ...auditInput, reconciliationLeaseOwnerToken: LEASE_OWNER_A })).toBe(false);
    expect(await store.touchTerminalAudit({ ...auditInput, reconciliationLeaseOwnerToken: LEASE_OWNER_B })).toBe(true);
    expect(await store.markTerminalReviewRequired({ ...auditInput, reconciliationLeaseOwnerToken: LEASE_OWNER_A })).toBe(false);
    expect(await store.markTerminalReviewRequired({ ...auditInput, reconciliationLeaseOwnerToken: LEASE_OWNER_B })).toBe(true);
    expect((await store.get(prepared.fingerprint))?.status).toBe("unknown");
  });

  it("audits an unchanged terminal receipt without changing its terminal result", async () => {
    const call = await makeCall();
    const record = await terminalRecord(call);
    const { store, touchTerminalAudit, markTerminalReviewRequired } = terminalStore(record);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(receiptFor(call)),
      lookupBySenderAndNonce: vi.fn(),
    };

    const summary = await reconcileFeeSplitSettlements({
      store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER, reconciliationLeaseOwnerToken: "lease-token",
    });

    expect(summary).toMatchObject({ scanned: 1, confirmed: 0, failed: 0, unknown: 0, reorgs: 0 });
    expect(touchTerminalAudit).toHaveBeenCalledWith({
      fingerprint: record.fingerprint,
      requestHash: record.requestHash,
      transaction: TX_HASH,
      receiptBlockNumber: "123",
      receiptBlockHash: BLOCK_HASH,
      reconciliationLeaseOwnerToken: "lease-token",
    });
    expect(markTerminalReviewRequired).not.toHaveBeenCalled();
    expect(record.status).toBe("confirmed");
    expect(chain.broadcast).not.toHaveBeenCalled();
    expect(chain.lookupBySenderAndNonce).not.toHaveBeenCalled();
  });

  it("demotes a terminal record with a canonical block mismatch to unknown without resending", async () => {
    const call = await makeCall();
    const record = await terminalRecord(call);
    const { store, touchTerminalAudit, markTerminalReviewRequired } = terminalStore(record);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      getBlockHash: vi.fn().mockResolvedValue(`0x${"c".repeat(64)}` as Hex),
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(receiptFor(call)),
      lookupBySenderAndNonce: vi.fn(),
    };

    const summary = await reconcileFeeSplitSettlements({
      store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER, reconciliationLeaseOwnerToken: "lease-token",
    });

    expect(summary).toMatchObject({ unknown: 1, reorgs: 1, confirmed: 0, failed: 0 });
    expect(markTerminalReviewRequired).toHaveBeenCalledWith({
      fingerprint: record.fingerprint,
      requestHash: record.requestHash,
      transaction: TX_HASH,
      receiptBlockNumber: "123",
      receiptBlockHash: BLOCK_HASH,
      reconciliationLeaseOwnerToken: "lease-token",
    });
    expect(touchTerminalAudit).not.toHaveBeenCalled();
    expect(chain.broadcast).not.toHaveBeenCalled();
    expect(chain.lookupBySenderAndNonce).not.toHaveBeenCalled();
  });

  it("requires manual review when the current receipt is at a different block location", async () => {
    const call = await makeCall();
    const record = await terminalRecord(call);
    const { store, touchTerminalAudit, markTerminalReviewRequired } = terminalStore(record);
    const movedReceipt = { ...receiptFor(call), blockNumber: 124n };
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(movedReceipt),
      lookupBySenderAndNonce: vi.fn(),
    };

    const summary = await reconcileFeeSplitSettlements({
      store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER, reconciliationLeaseOwnerToken: "lease-token",
    });

    expect(summary).toMatchObject({ unknown: 1, reorgs: 1, confirmed: 0, failed: 0 });
    expect(markTerminalReviewRequired).toHaveBeenCalledOnce();
    expect(touchTerminalAudit).not.toHaveBeenCalled();
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  it("demotes a Base terminal receipt that is not at the required finalized head", async () => {
    const original = await makeCall();
    const call: FeeSplitCall = {
      ...original,
      network: "eip155:8453",
      quote: { ...original.quote, chainId: "8453" },
    };
    const record = await terminalRecord(call);
    const { store, touchTerminalAudit, markTerminalReviewRequired } = terminalStore(record);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      getFinalizedBlockNumber: vi.fn().mockResolvedValue(122n),
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(receiptFor(call)),
      lookupBySenderAndNonce: vi.fn(),
    };

    const summary = await reconcileFeeSplitSettlements({
      store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER, requireBaseFinalizedBlock: true,
      reconciliationLeaseOwnerToken: "lease-token",
    });

    expect(summary).toMatchObject({ unknown: 1, awaitingConfirmations: 1, confirmed: 0, failed: 0, reorgs: 0 });
    expect(markTerminalReviewRequired).toHaveBeenCalledOnce();
    expect(touchTerminalAudit).not.toHaveBeenCalled();
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  it("keeps a terminal record terminal and touches its audit time when receipt lookup errors", async () => {
    const call = await makeCall();
    const record = await terminalRecord(call, "failed");
    const { store, touchTerminalAudit, markTerminalReviewRequired } = terminalStore(record);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockRejectedValue(new Error("receipt provider unavailable")),
      lookupBySenderAndNonce: vi.fn(),
    };

    const summary = await reconcileFeeSplitSettlements({
      store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER,
    });

    expect(summary).toMatchObject({ scanned: 1, confirmed: 0, failed: 0, finalityErrors: 1, reorgs: 0 });
    expect(touchTerminalAudit).toHaveBeenCalledOnce();
    expect(markTerminalReviewRequired).not.toHaveBeenCalled();
    expect(record.status).toBe("failed");
    expect(chain.broadcast).not.toHaveBeenCalled();
    expect(chain.lookupBySenderAndNonce).not.toHaveBeenCalled();
  });

  it("persists actual Base fee components when a Mainnet transaction is recovered after restart", async () => {
    const original = await makeCall();
    const call: FeeSplitCall = {
      ...original,
      network: "eip155:8453",
      quote: { ...original.quote, chainId: "8453" },
    };
    const store = new InMemoryFeeSplitSettlementStore();
    const record = await reserveSubmitted(store, call);
    const actualFeeBreakdown = {
      l2FeeWei: "6", l1FeeWei: "5", operatorFeeWei: "7", totalFeeWei: "18",
    };
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(receiptFor(call)),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
      getActualBaseFeeBreakdown: vi.fn().mockResolvedValue(actualFeeBreakdown),
    };

    const summary = await reconcileFeeSplitSettlements({
      store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER,
    });

    expect(summary).toMatchObject({ confirmed: 1, pending: 0, feeAccountingErrors: 0 });
    expect(await store.get(record.fingerprint)).toMatchObject({ status: "confirmed", actualFeeBreakdown });
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  it("keeps a recovered Base transaction pending until every actual fee component is available", async () => {
    const original = await makeCall();
    const call: FeeSplitCall = {
      ...original,
      network: "eip155:8453",
      quote: { ...original.quote, chainId: "8453" },
    };
    const store = new InMemoryFeeSplitSettlementStore();
    const record = await reserveSubmitted(store, call);
    const actualFeeBreakdown = {
      l2FeeWei: "6", l1FeeWei: "5", operatorFeeWei: "7", totalFeeWei: "18",
    };
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(receiptFor(call)),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
      getActualBaseFeeBreakdown: vi.fn().mockRejectedValueOnce(new Error("oracle unavailable"))
        .mockResolvedValueOnce(actualFeeBreakdown),
    };
    const input = { store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER };

    expect(await reconcileFeeSplitSettlements(input)).toMatchObject({ pending: 1, confirmed: 0, feeAccountingErrors: 1 });
    expect(await store.get(record.fingerprint)).toMatchObject({ status: "submitted" });
    expect(await reconcileFeeSplitSettlements(input)).toMatchObject({ pending: 0, confirmed: 1, feeAccountingErrors: 0 });
    expect(await store.get(record.fingerprint)).toMatchObject({ status: "confirmed", actualFeeBreakdown });
  });

  it("reconciles a stored hash to confirmed from the exact PaymentSplit and removes ciphertext", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const prepared = await reserveSubmitted(store, call);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(),
      prepare: vi.fn(),
      broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(receiptFor(call)),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    };

    const summary = await reconcileFeeSplitSettlements({
      store,
      chain,
      transactionCipher: CIPHER,
      splitterAddress: SPLITTER,
    });

    expect(summary).toEqual({
      scanned: 1, confirmed: 1, failed: 0, pending: 0, unknown: 0, storageConflicts: 0,
      lookupFound: 0, lookupNotFound: 0, lookupUnsupported: 0, lookupErrors: 0, nonceConflicts: 0,
      awaitingConfirmations: 0, reorgs: 0, finalityErrors: 0, stateInconsistencies: 0, feeAccountingErrors: 0,
    });
    expect(chain.waitForReceipt).toHaveBeenCalledWith(TX_HASH, 5_000);
    expect(chain.simulate).not.toHaveBeenCalled();
    expect(chain.prepare).not.toHaveBeenCalled();
    expect(chain.broadcast).not.toHaveBeenCalled();
    const record = await store.get(prepared.fingerprint);
    expect(record).toMatchObject({
      status: "confirmed",
      transaction: TX_HASH,
      receiptBlockNumber: "123",
      receiptBlockHash: BLOCK_HASH,
      result: { success: true, network: NETWORK },
    });
    expect(record?.encryptedSignedTransaction).toBeUndefined();
  });

  it("leaves a reserved row with a hash untouched and does no chain lookup", async () => {
    const call = await makeCall();
    const sourceStore = new InMemoryFeeSplitSettlementStore();
    const reservation = await sourceStore.reserve(call);
    if (reservation.kind !== "reserved") throw new Error("Expected reservation");
    const record = { ...reservation.record, transaction: TX_HASH };
    const original = structuredClone(record);
    const listReconciliationCandidates = vi.fn().mockResolvedValue([record]);
    const store = { listReconciliationCandidates } as unknown as FeeSplitSettlementStore;
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn(), lookupBySenderAndNonce: vi.fn(),
    };

    const summary = await reconcileFeeSplitSettlements({
      store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER,
    });

    expect(summary).toEqual({
      scanned: 1, confirmed: 0, failed: 0, pending: 0, unknown: 1, storageConflicts: 0,
      lookupFound: 0, lookupNotFound: 0, lookupUnsupported: 0, lookupErrors: 0, nonceConflicts: 0,
      awaitingConfirmations: 0, reorgs: 0, finalityErrors: 0, stateInconsistencies: 1, feeAccountingErrors: 0,
    });
    expect(chain.waitForReceipt).not.toHaveBeenCalled();
    expect(chain.lookupBySenderAndNonce).not.toHaveBeenCalled();
    expect(chain.broadcast).not.toHaveBeenCalled();
    expect(record).toEqual(original);
  });

  it("keeps a receipt pending when its canonical block has insufficient confirmations", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const submitted = await reserveSubmitted(store, call);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      getCurrentBlockNumber: vi.fn().mockResolvedValue(124n),
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(receiptFor(call)),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    };

    const summary = await reconcileFeeSplitSettlements({
      store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER, confirmationsRequired: 3,
    });

    expect(summary).toMatchObject({ pending: 1, confirmed: 0, failed: 0, awaitingConfirmations: 1 });
    expect(await store.get(submitted.fingerprint)).toMatchObject({ status: "submitted", transaction: TX_HASH });
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  it("detects a canonical block hash mismatch and does not finalize a reorged receipt", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const submitted = await reserveSubmitted(store, call);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      getBlockHash: vi.fn().mockResolvedValue(`0x${"c".repeat(64)}` as Hex),
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(receiptFor(call)),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    };

    const summary = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });

    expect(summary).toMatchObject({ pending: 1, confirmed: 0, failed: 0, reorgs: 1 });
    expect(await store.get(submitted.fingerprint)).toMatchObject({ status: "submitted", transaction: TX_HASH });
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  it("keeps a receipt with missing block identity pending rather than terminal", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const submitted = await reserveSubmitted(store, call);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue({ status: "success", logs: [] }),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    };

    const summary = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });

    expect(summary).toMatchObject({ pending: 1, confirmed: 0, failed: 0, finalityErrors: 1 });
    expect(await store.get(submitted.fingerprint)).toMatchObject({ status: "submitted", transaction: TX_HASH });
  });

  it("fails closed when finality RPC errors or times out", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const submitted = await reserveSubmitted(store, call);
    const receipt = receiptFor(call);
    const providerError: FeeSplitChainClient = {
      ...FINALITY_READER,
      getCurrentBlockNumber: vi.fn().mockRejectedValue(new Error("head RPC failed")),
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(receipt),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    };
    const errorSummary = await reconcileFeeSplitSettlements({
      store, chain: providerError, transactionCipher: CIPHER, splitterAddress: SPLITTER,
    });
    expect(errorSummary).toMatchObject({ pending: 1, confirmed: 0, failed: 0, finalityErrors: 1 });
    expect(await store.get(submitted.fingerprint)).toMatchObject({ status: "submitted", transaction: TX_HASH });

    const timeoutChain: FeeSplitChainClient = {
      ...FINALITY_READER,
      getCurrentBlockNumber: () => new Promise<bigint>(() => {}),
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(receipt),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    };
    const timeoutSummary = await reconcileFeeSplitSettlements({
      store, chain: timeoutChain, transactionCipher: CIPHER, splitterAddress: SPLITTER, finalityTimeoutMs: 5,
    });
    expect(timeoutSummary).toMatchObject({ pending: 1, confirmed: 0, failed: 0, finalityErrors: 1 });
    expect(await store.get(submitted.fingerprint)).toMatchObject({ status: "submitted", transaction: TX_HASH });
  });

  it("marks a proven reverted receipt failed while never rebroadcasting", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const submitted = await reserveSubmitted(store, call);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(),
      prepare: vi.fn(),
      broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue({ status: "reverted", logs: [], blockNumber: 124n, blockHash: BLOCK_HASH }),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    };
    const summary = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });
    expect(summary).toMatchObject({ failed: 1, confirmed: 0 });
    expect(await store.get(submitted.fingerprint)).toMatchObject({
      status: "failed",
      result: { errorReason: "splitter_transaction_reverted" },
    });
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  it("does not confirm a receipt whose event has an altered payer, amount, or policy hash", async () => {
    const variants: Array<Parameters<typeof receiptFor>[1]> = [
      { payer: "0x0000000000000000000000000000000000000001" },
      { gross: 49_999n },
      { policyHash: `0x${"0".repeat(64)}` as Hex },
    ];
    for (const variant of variants) {
      const call = await makeCall();
      const receipt = receiptFor(call, variant);
      const store = new InMemoryFeeSplitSettlementStore();
      const submitted = await reserveSubmitted(store, call);
      const chain: FeeSplitChainClient = {
        ...FINALITY_READER,
        simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(), waitForReceipt: vi.fn().mockResolvedValue(receipt),
        lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
      };
      const summary = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });
      expect(summary.failed).toBe(1);
      expect(await store.get(submitted.fingerprint)).toMatchObject({
        status: "failed",
        result: { errorReason: "splitter_event_mismatch" },
      });
    }
  });

  it("leaves hashless legacy unknown rows blocked and skips receipt lookup and broadcast", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const reservation = await store.reserve(call);
    if (reservation.kind !== "reserved") throw new Error("Expected a fresh reservation");
    await store.markSubmissionUnknown({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      reservationToken: reservation.reservationToken,
      result: { success: false, transaction: "", network: NETWORK, errorReason: "settlement_status_unknown" },
    });
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(), waitForReceipt: vi.fn(),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    };

    const summary = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });

    expect(summary).toMatchObject({ scanned: 1, unknown: 1, confirmed: 0, failed: 0 });
    expect(chain.waitForReceipt).not.toHaveBeenCalled();
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  it("keeps a submitted hash pending when no receipt is available and does not rebroadcast", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const submitted = await reserveSubmitted(store, call);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(), waitForReceipt: vi.fn().mockResolvedValue(null),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    };

    const summary = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });

    expect(summary).toMatchObject({ pending: 1, confirmed: 0, failed: 0 });
    expect(await store.get(submitted.fingerprint)).toMatchObject({ status: "submitted", transaction: TX_HASH });
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  it("replays a prepared row only with the exact encrypted bytes if no receipt exists", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const prepared = await reservePrepared(store, call);
    const broadcast = vi.fn().mockImplementation(async (raw: Hex) => {
      expect(raw).toBe(SERIALIZED_TRANSACTION);
      expect(keccak256(raw)).toBe(TX_HASH);
      return TX_HASH;
    });
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(),
      prepare: vi.fn(),
      broadcast,
      waitForReceipt: vi.fn().mockResolvedValue(null),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    };

    const summary = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });

    expect(summary).toMatchObject({ pending: 1, confirmed: 0, failed: 0 });
    expect(chain.waitForReceipt).toHaveBeenCalledWith(TX_HASH, 5_000);
    expect(broadcast).toHaveBeenCalledExactlyOnceWith(SERIALIZED_TRANSACTION);
    expect(chain.simulate).not.toHaveBeenCalled();
    expect(chain.prepare).not.toHaveBeenCalled();
    expect(await store.get(prepared.fingerprint)).toMatchObject({ status: "submitted", transaction: TX_HASH });
  });

  it("marks an exact sender+nonce match submitted without rebroadcasting", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const prepared = await reservePrepared(store, call);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(),
      prepare: vi.fn(),
      broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(null),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "found", transaction: observedTransaction(call) }),
    };

    const summary = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });

    expect(summary).toMatchObject({ pending: 1, lookupFound: 1, nonceConflicts: 0 });
    expect(chain.lookupBySenderAndNonce).toHaveBeenCalledExactlyOnceWith(BUYER_ACCOUNT.address.toLowerCase(), 2);
    expect(chain.broadcast).not.toHaveBeenCalled();
    expect(await store.get(prepared.fingerprint)).toMatchObject({ status: "submitted", transaction: TX_HASH });
  });

  it("records a different same-nonce hash as a conflict and never adopts it as an automatic fee replacement", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const prepared = await reservePrepared(store, call);
    const replacementHash = `0x${"c".repeat(64)}` as Hex;
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(),
      prepare: vi.fn(),
      broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(null),
      // Same sender, nonce, destination, value and calldata, but a different hash is an unapproved replacement.
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({
        status: "found",
        transaction: observedTransaction(call, { hash: replacementHash }),
      }),
    };

    const summary = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });
    const record = await store.get(prepared.fingerprint);

    expect(summary).toMatchObject({ pending: 1, lookupFound: 1, nonceConflicts: 1 });
    expect(chain.broadcast).not.toHaveBeenCalled();
    expect(record).toMatchObject({
      status: "unknown",
      transaction: TX_HASH,
      result: {
        errorReason: "settlement_nonce_conflict",
        extra: {
          conflictingTransactionHash: replacementHash,
          relayerAddress: BUYER_ACCOUNT.address.toLowerCase(),
          nonce: "2",
        },
      },
    });
    expect(record?.encryptedSignedTransaction).toBeDefined();

    const secondPass = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });
    expect(secondPass).toMatchObject({ pending: 1, nonceConflicts: 1 });
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  it("treats a found transaction with mismatched calldata or chain ID as a nonce conflict", async () => {
    for (const overrides of [
      { input: "0xabcd" as Hex },
      { chainId: 1 },
      { to: "0x0000000000000000000000000000000000000001" as `0x${string}` },
    ]) {
      const call = await makeCall();
      const store = new InMemoryFeeSplitSettlementStore();
      const prepared = await reservePrepared(store, call);
      const chain: FeeSplitChainClient = {
        ...FINALITY_READER,
        simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
        waitForReceipt: vi.fn().mockResolvedValue(null),
        lookupBySenderAndNonce: vi.fn().mockResolvedValue({
          status: "found", transaction: observedTransaction(call, overrides),
        }),
      };

      const summary = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });

      expect(summary.nonceConflicts).toBe(1);
      expect(chain.broadcast).not.toHaveBeenCalled();
      expect(await store.get(prepared.fingerprint)).toMatchObject({ status: "unknown", result: { errorReason: "settlement_nonce_conflict" } });
    }
  });

  it("does not resend prepared bytes when the provider method is unsupported", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const prepared = await reservePrepared(store, call);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(null),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "unsupported" }),
    };

    const summary = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });

    expect(summary).toMatchObject({ pending: 1, lookupUnsupported: 1, lookupNotFound: 0 });
    expect(chain.broadcast).not.toHaveBeenCalled();
    expect(await store.get(prepared.fingerprint)).toMatchObject({ status: "prepared", transaction: TX_HASH });
  });

  it("fails closed on provider errors and receipt timeouts without rebroadcasting", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const prepared = await reservePrepared(store, call);
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(),
      waitForReceipt: vi.fn().mockResolvedValue(null),
      lookupBySenderAndNonce: vi.fn().mockRejectedValue(new Error("provider timeout")),
    };

    const summary = await reconcileFeeSplitSettlements({ store, chain, transactionCipher: CIPHER, splitterAddress: SPLITTER });

    expect(summary).toMatchObject({ pending: 1, lookupErrors: 1, lookupNotFound: 0 });
    expect(chain.broadcast).not.toHaveBeenCalled();
    expect(await store.get(prepared.fingerprint)).toMatchObject({ status: "prepared", transaction: TX_HASH });

    const receiptTimeout = {
      ...chain,
      waitForReceipt: vi.fn().mockRejectedValue(new Error("receipt timeout")),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    } satisfies FeeSplitChainClient;
    const timeoutSummary = await reconcileFeeSplitSettlements({
      store, chain: receiptTimeout, transactionCipher: CIPHER, splitterAddress: SPLITTER,
    });
    expect(timeoutSummary).toMatchObject({ pending: 1, lookupNotFound: 0 });
    expect(receiptTimeout.lookupBySenderAndNonce).not.toHaveBeenCalled();
    expect(receiptTimeout.broadcast).not.toHaveBeenCalled();
  });
});
