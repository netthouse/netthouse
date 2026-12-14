import { describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, type Hex, type Log } from "viem";
import {
  createViemFeeSplitChainClient,
  InMemoryFeeSplitSettlementStore,
  NETTHOUSE_FEE_SPLITTER_ABI,
  ViemFeeSplitSettlementAdapter,
  type FeeSplitChainClient,
  type FeeSplitTransactionPlan,
  type SplitterReceipt,
} from "../src/x402/v2/contract-adapter.js";
import type { FeeSplitCall } from "../src/x402/v2/fee-split-facilitator.js";
import { createSignedTransactionCipher } from "../src/x402/v2/signed-transaction-cipher.js";
import {
  FeeSplitSettlementStateInconsistentError,
  type FeeSplitSettlementStore,
} from "../src/x402/v2/settlement-store.js";
import { hashFeeQuote, makeAuthorizationNonce } from "@netthouse/sdk/x402-v2";
import {
  ASSET,
  BUYER_ACCOUNT,
  FEE_RECIPIENT_ACCOUNT,
  NETWORK,
  SELLER_ACCOUNT,
  SPLITTER,
  makeFeeQuoteEnvelope,
} from "./fixtures/x402-v2.js";

const SERIALIZED_TRANSACTION = "0x1234567890abcdef" as Hex;
const TX_HASH = keccak256(SERIALIZED_TRANSACTION);
const BLOCK_HASH = `0x${"e".repeat(64)}` as Hex;
const REORGED_BLOCK_HASH = `0x${"d".repeat(64)}` as Hex;
const CIPHER = createSignedTransactionCipher(`0x${"1".repeat(64)}` as Hex);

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
      value: "50000",
      validAfter: "100",
      validBefore: String(Number(envelope.quote.expiry) - 1),
      nonce: makeAuthorizationNonce(quoteId),
    },
    buyerSignature: `0x${"b".repeat(130)}` as Hex,
  };
}

function makePlan(call: FeeSplitCall, nonce = 0): FeeSplitTransactionPlan {
  return {
    chainId: Number(call.quote.chainId),
    relayerAddress: BUYER_ACCOUNT.address.toLowerCase(),
    nonce,
    to: SPLITTER.toLowerCase(),
    value: "0",
    dataHash: keccak256("0xabcd"),
    gas: "500000",
    type: "eip1559",
    maxFeePerGas: "1000000000",
    maxPriorityFeePerGas: "100000000",
  };
}

function makeChain(overrides: Partial<FeeSplitChainClient> = {}): FeeSplitChainClient {
  return {
    simulate: vi.fn().mockResolvedValue({ request: "simulated" }),
    prepare: vi.fn(async () => ({ serializedTransaction: SERIALIZED_TRANSACTION, plan: makePlan(await makeCall()) })),
    broadcast: vi.fn().mockResolvedValue(TX_HASH),
    waitForReceipt: vi.fn().mockResolvedValue(null),
    lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    getCurrentBlockNumber: vi.fn().mockResolvedValue(200n),
    getBlockHash: vi.fn().mockResolvedValue(BLOCK_HASH),
    getFinalizedBlockNumber: vi.fn().mockResolvedValue(123n),
    ...overrides,
  };
}

function successReceipt(call: FeeSplitCall): SplitterReceipt {
  const fee = (BigInt(call.quote.gross) * BigInt(call.quote.feeBps)) / 10_000n;
  const topics = encodeEventTopics({
    abi: NETTHOUSE_FEE_SPLITTER_ABI,
    eventName: "PaymentSplit",
    args: {
      payer: BUYER_ACCOUNT.address,
      seller: SELLER_ACCOUNT.address,
      feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
    },
  });
  const data = encodeAbiParameters(
    [
      { type: "address" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "bytes32" },
      { type: "bytes32" },
      { type: "bytes32" },
    ],
    [
      ASSET,
      BigInt(call.quote.gross),
      fee,
      BigInt(call.quote.gross) - fee,
      call.quoteId,
      call.quote.resourceHash as Hex,
      call.quote.policyHash as Hex,
    ],
  );
  return {
    status: "success",
    logs: [{ address: SPLITTER, data, topics } as unknown as Log],
    blockNumber: 123n,
    blockHash: BLOCK_HASH,
    gasUsed: 21_000n,
    effectiveGasPrice: 2_000_000_000n,
    l1Fee: 1_000n,
  };
}

describe("ViemFeeSplitSettlementAdapter", () => {
  it("rejects a daily settlement cap before simulation or broadcast", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    vi.spyOn(store, "reserve").mockResolvedValue({ kind: "budget_exceeded" });
    const chain = makeChain();

    const result = await new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store, 10).settle(call);

    expect(result).toMatchObject({ success: false, errorReason: "settlement_daily_limit_exceeded", transaction: "" });
    expect(chain.simulate).not.toHaveBeenCalled();
    expect(chain.prepare).not.toHaveBeenCalled();
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  it("rejects a gas-budget cap after signing but before raw broadcast", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    vi.spyOn(store, "markPrepared").mockResolvedValue({ kind: "budget_exceeded" });
    const chain = makeChain();

    const result = await new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store, 10).settle(call);

    expect(result).toMatchObject({ success: false, errorReason: "settlement_fee_budget_exceeded", transaction: "" });
    expect(chain.prepare).toHaveBeenCalledOnce();
    expect(chain.broadcast).not.toHaveBeenCalled();
    expect(store.snapshot()).toMatchObject([{ status: "failed", result: { errorReason: "settlement_fee_budget_exceeded" } }]);
  });

  it("resumes a version-1 hashless reservation after a crash before prepared persistence", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const reservation = await store.reserve(call);
    expect(reservation.kind).toBe("reserved");
    const chain = makeChain();

    const result = await new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store, 10).settle(call);

    expect(result).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: TX_HASH });
    expect(chain.simulate).toHaveBeenCalledOnce();
    expect(chain.prepare).toHaveBeenCalledOnce();
    expect(chain.broadcast).toHaveBeenCalledExactlyOnceWith(SERIALIZED_TRANSACTION);
    expect(store.snapshot()).toMatchObject([{ status: "submitted", transaction: TX_HASH }]);
  });

  it("durably commits the locally signed hash and encrypted bytes before raw broadcast", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const broadcast = vi.fn(async (serialized: Hex) => {
      expect(store.snapshot()).toMatchObject([{
        status: "prepared",
        transaction: TX_HASH,
        transactionPlan: makePlan(call),
      }]);
      const saved = store.snapshot()[0]?.encryptedSignedTransaction;
      expect(saved).toBeDefined();
      expect(CIPHER.decrypt(saved!)).toBe(serialized);
      return TX_HASH;
    });
    const chain: FeeSplitChainClient = {
      simulate: vi.fn().mockResolvedValue({ request: "simulated" }),
      prepare: vi.fn().mockResolvedValue({ serializedTransaction: SERIALIZED_TRANSACTION, plan: makePlan(call) }),
      broadcast,
      waitForReceipt: vi.fn().mockResolvedValue(successReceipt(call)),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
      getCurrentBlockNumber: vi.fn().mockResolvedValue(200n),
      getBlockHash: vi.fn().mockResolvedValue(BLOCK_HASH),
    };
    const adapter = new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store, 10);

    const result = await adapter.settle(call);

    expect(chain.simulate).toHaveBeenCalledWith(call);
    expect(chain.prepare).toHaveBeenCalledWith({ request: "simulated" });
    expect(broadcast).toHaveBeenCalledExactlyOnceWith(SERIALIZED_TRANSACTION);
    expect(result).toMatchObject({
      success: true,
      transaction: TX_HASH,
      network: NETWORK,
      payer: BUYER_ACCOUNT.address,
      amount: "50000",
      extra: {
        assetTransferMethod: "netthouse-fee-split",
        gross: "50000",
        fee: "5000",
        sellerNet: "45000",
      },
    });
    expect(store.snapshot()).toMatchObject([{ status: "confirmed", transaction: TX_HASH }]);
    expect(store.snapshot()[0]?.encryptedSignedTransaction).toBeUndefined();
  });

  it("persists all observed Base fee components before confirming a Mainnet settlement", async () => {
    const original = await makeCall();
    const call: FeeSplitCall = {
      ...original,
      network: "eip155:8453",
      quote: { ...original.quote, chainId: "8453" },
    };
    const actualFeeBreakdown = {
      l2FeeWei: "42000000000000",
      l1FeeWei: "9000000000000",
      operatorFeeWei: "1000000000000",
      totalFeeWei: "52000000000000",
    };
    const store = new InMemoryFeeSplitSettlementStore();
    const chain = makeChain({
      prepare: vi.fn().mockResolvedValue({ serializedTransaction: SERIALIZED_TRANSACTION, plan: makePlan(call) }),
      waitForReceipt: vi.fn().mockResolvedValue(successReceipt(call)),
      getActualBaseFeeBreakdown: vi.fn().mockResolvedValue(actualFeeBreakdown),
    });
    const result = await new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store, 10).settle(call);

    expect(result).toMatchObject({ success: true, transaction: TX_HASH });
    expect(chain.getActualBaseFeeBreakdown).toHaveBeenCalledExactlyOnceWith(successReceipt(call));
    expect(store.snapshot()).toMatchObject([{ status: "confirmed", actualFeeBreakdown }]);
  });

  it("keeps a finalized Base receipt pending if any actual fee component is unavailable", async () => {
    const original = await makeCall();
    const call: FeeSplitCall = {
      ...original,
      network: "eip155:8453",
      quote: { ...original.quote, chainId: "8453" },
    };
    const actualFeeBreakdown = {
      l2FeeWei: "42000000000000",
      l1FeeWei: "9000000000000",
      operatorFeeWei: "1000000000000",
      totalFeeWei: "52000000000000",
    };
    const store = new InMemoryFeeSplitSettlementStore();
    const chain = makeChain({
      prepare: vi.fn().mockResolvedValue({ serializedTransaction: SERIALIZED_TRANSACTION, plan: makePlan(call) }),
      waitForReceipt: vi.fn().mockResolvedValue(successReceipt(call)),
      getActualBaseFeeBreakdown: vi.fn().mockRejectedValueOnce(new Error("oracle unavailable"))
        .mockResolvedValueOnce(actualFeeBreakdown),
    });
    const adapter = new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store, 10);

    expect(await adapter.settle(call)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: TX_HASH });
    expect(store.snapshot()).toMatchObject([{ status: "submitted" }]);
    expect(await adapter.settle(call)).toMatchObject({ success: true, transaction: TX_HASH });
    expect(chain.broadcast).toHaveBeenCalledTimes(1);
    expect(store.snapshot()).toMatchObject([{ status: "confirmed", actualFeeBreakdown }]);
  });

  it("returns the known hash while a submitted transaction has no receipt and does not rebroadcast", async () => {
    const call = await makeCall();
    const waitForReceipt = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(successReceipt(call));
    const chain = makeChain({ waitForReceipt });
    const store = new InMemoryFeeSplitSettlementStore();
    const adapter = new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store, 10);

    const first = await adapter.settle(call);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: TX_HASH });
    const second = await adapter.settle(call);
    expect(second).toMatchObject({ success: true, transaction: TX_HASH });
    expect(chain.broadcast).toHaveBeenCalledExactlyOnceWith(SERIALIZED_TRANSACTION);
  });

  it("keeps a shallow receipt pending, then finalizes it after the configured depth without rebroadcast", async () => {
    const call = await makeCall();
    let head = 124n;
    const chain = makeChain({
      waitForReceipt: vi.fn().mockResolvedValue(successReceipt(call)),
      getCurrentBlockNumber: vi.fn(async () => head),
    });
    const store = new InMemoryFeeSplitSettlementStore();
    const adapter = new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store, 10, 3, 10);

    const shallow = await adapter.settle(call);
    expect(shallow).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: TX_HASH });
    expect(store.snapshot()).toMatchObject([{ status: "submitted", transaction: TX_HASH }]);

    head = 125n;
    const final = await adapter.settle(call);
    expect(final).toMatchObject({ success: true, transaction: TX_HASH });
    expect(chain.broadcast).toHaveBeenCalledExactlyOnceWith(SERIALIZED_TRANSACTION);
    expect(store.snapshot()).toMatchObject([{ status: "confirmed", transaction: TX_HASH }]);
  });

  it("requires the Base finalized head before confirming a Production settlement", async () => {
    const original = await makeCall();
    const call: FeeSplitCall = {
      ...original,
      network: "eip155:8453",
      quote: { ...original.quote, chainId: "8453" },
    };
    const actualFeeBreakdown = {
      l2FeeWei: "42000000000000",
      l1FeeWei: "9000000000000",
      operatorFeeWei: "1000000000000",
      totalFeeWei: "52000000000000",
    };
    let finalizedHead = 122n;
    const chain = makeChain({
      prepare: vi.fn().mockResolvedValue({ serializedTransaction: SERIALIZED_TRANSACTION, plan: makePlan(call) }),
      waitForReceipt: vi.fn().mockResolvedValue(successReceipt(call)),
      getFinalizedBlockNumber: vi.fn(async () => finalizedHead),
      getActualBaseFeeBreakdown: vi.fn().mockResolvedValue(actualFeeBreakdown),
    });
    const store = new InMemoryFeeSplitSettlementStore();
    const adapter = new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store, 10, 1, 10, true);

    expect(await adapter.settle(call)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: TX_HASH });
    expect(store.snapshot()).toMatchObject([{ status: "submitted" }]);
    expect(chain.getFinalizedBlockNumber).toHaveBeenCalledOnce();
    await adapter.simulate(call);
    expect(chain.simulate).toHaveBeenCalledOnce();

    finalizedHead = 123n;
    expect(await adapter.settle(call)).toMatchObject({ success: true, transaction: TX_HASH });
    expect(chain.getFinalizedBlockNumber).toHaveBeenCalledTimes(2);
    expect(chain.broadcast).toHaveBeenCalledTimes(1);
    expect(await adapter.recover(call)).toMatchObject({ success: true, transaction: TX_HASH });
    expect(chain.broadcast).toHaveBeenCalledOnce();
  });

  it("waits briefly for Base finality during the first settlement request", async () => {
    const original = await makeCall();
    const call: FeeSplitCall = {
      ...original,
      network: "eip155:8453",
      quote: { ...original.quote, chainId: "8453" },
    };
    const actualFeeBreakdown = {
      l2FeeWei: "42000000000000",
      l1FeeWei: "9000000000000",
      operatorFeeWei: "1000000000000",
      totalFeeWei: "52000000000000",
    };
    const getFinalizedBlockNumber = vi.fn().mockResolvedValueOnce(122n).mockResolvedValue(123n);
    const chain = makeChain({
      prepare: vi.fn().mockResolvedValue({ serializedTransaction: SERIALIZED_TRANSACTION, plan: makePlan(call) }),
      waitForReceipt: vi.fn().mockResolvedValue(successReceipt(call)),
      getFinalizedBlockNumber,
      getActualBaseFeeBreakdown: vi.fn().mockResolvedValue(actualFeeBreakdown),
    });
    const store = new InMemoryFeeSplitSettlementStore();
    const adapter = new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store, 10, 1, 10, true, 1_000);

    const result = await adapter.settle(call);

    expect(result).toMatchObject({ success: true, transaction: TX_HASH });
    expect(getFinalizedBlockNumber).toHaveBeenCalledTimes(2);
    expect(chain.broadcast).toHaveBeenCalledOnce();
    expect(store.snapshot()).toMatchObject([{ status: "confirmed", transaction: TX_HASH }]);
  });

  it("recovers and finalizes the exact persisted submitted transaction without reserving or broadcasting another", async () => {
    const original = await makeCall();
    const call: FeeSplitCall = {
      ...original,
      network: "eip155:8453",
      quote: { ...original.quote, chainId: "8453" },
    };
    const actualFeeBreakdown = {
      l2FeeWei: "42000000000000",
      l1FeeWei: "9000000000000",
      operatorFeeWei: "1000000000000",
      totalFeeWei: "52000000000000",
    };
    const store = new InMemoryFeeSplitSettlementStore();
    const reserveSpy = vi.spyOn(store, "reserve");
    const initialChain = makeChain({
      prepare: vi.fn().mockResolvedValue({ serializedTransaction: SERIALIZED_TRANSACTION, plan: makePlan(call) }),
      waitForReceipt: vi.fn().mockResolvedValue(successReceipt(call)),
      getFinalizedBlockNumber: vi.fn().mockResolvedValue(122n),
      getActualBaseFeeBreakdown: vi.fn().mockResolvedValue(actualFeeBreakdown),
    });
    const initialAdapter = new ViemFeeSplitSettlementAdapter(initialChain, SPLITTER, CIPHER, store, 10, 1, 10, true);
    expect(await initialAdapter.settle(call)).toMatchObject({
      success: false,
      errorReason: "settlement_pending",
      transaction: TX_HASH,
    });
    expect(store.snapshot()).toMatchObject([{ status: "submitted", transaction: TX_HASH }]);

    const getFinalizedBlockNumber = vi.fn().mockResolvedValueOnce(122n).mockResolvedValue(123n);
    const recoveryChain = makeChain({
      waitForReceipt: vi.fn().mockResolvedValue(successReceipt(call)),
      getFinalizedBlockNumber,
      getActualBaseFeeBreakdown: vi.fn().mockResolvedValue(actualFeeBreakdown),
    });
    const recoveryAdapter = new ViemFeeSplitSettlementAdapter(
      recoveryChain,
      SPLITTER,
      CIPHER,
      store,
      10,
      1,
      10,
      true,
      1_000,
    );

    const recovered = await recoveryAdapter.recover(call);

    expect(recovered).toMatchObject({ success: true, transaction: TX_HASH });
    expect(getFinalizedBlockNumber).toHaveBeenCalledTimes(2);
    expect(reserveSpy).toHaveBeenCalledOnce();
    expect(recoveryChain.simulate).not.toHaveBeenCalled();
    expect(recoveryChain.prepare).not.toHaveBeenCalled();
    expect(recoveryChain.broadcast).not.toHaveBeenCalled();
    expect(store.snapshot()).toMatchObject([{ status: "confirmed", transaction: TX_HASH }]);
  });

  it("revalidates a cached Base confirmation against its persisted receipt block and finalized head", async () => {
    const original = await makeCall();
    const call: FeeSplitCall = {
      ...original,
      network: "eip155:8453",
      quote: { ...original.quote, chainId: "8453" },
    };
    const actualFeeBreakdown = {
      l2FeeWei: "42000000000000",
      l1FeeWei: "9000000000000",
      operatorFeeWei: "1000000000000",
      totalFeeWei: "52000000000000",
    };
    const store = new InMemoryFeeSplitSettlementStore();
    const legacyChain = makeChain({
      prepare: vi.fn().mockResolvedValue({ serializedTransaction: SERIALIZED_TRANSACTION, plan: makePlan(call) }),
      waitForReceipt: vi.fn().mockResolvedValue(successReceipt(call)),
      getActualBaseFeeBreakdown: vi.fn().mockResolvedValue(actualFeeBreakdown),
    });
    expect(await new ViemFeeSplitSettlementAdapter(legacyChain, SPLITTER, CIPHER, store, 10).settle(call))
      .toMatchObject({ success: true, transaction: TX_HASH });
    const terminalSnapshot = store.snapshot();

    let finalizedHead = 122n;
    let currentReceipt = successReceipt(call);
    const retryChain = makeChain({
      waitForReceipt: vi.fn(async () => currentReceipt),
      getFinalizedBlockNumber: vi.fn(async () => finalizedHead),
    });
    const adapter = new ViemFeeSplitSettlementAdapter(retryChain, SPLITTER, CIPHER, store, 10, 1, 10, true);

    expect(await adapter.settle(call)).toMatchObject({
      success: false,
      errorReason: "settlement_pending",
      transaction: TX_HASH,
    });
    expect(retryChain.broadcast).not.toHaveBeenCalled();
    expect(store.snapshot()).toEqual(terminalSnapshot);

    currentReceipt = { ...successReceipt(call), blockNumber: 124n };
    expect(await adapter.settle(call)).toMatchObject({
      success: false,
      errorReason: "settlement_pending",
      transaction: TX_HASH,
    });
    expect(retryChain.getFinalizedBlockNumber).toHaveBeenCalledTimes(1);
    expect(store.snapshot()).toEqual(terminalSnapshot);

    currentReceipt = successReceipt(call);
    finalizedHead = 123n;
    expect(await adapter.settle(call)).toMatchObject({ success: true, transaction: TX_HASH });
    expect(retryChain.broadcast).not.toHaveBeenCalled();
    expect(retryChain.waitForReceipt).toHaveBeenCalledTimes(3);
    expect(retryChain.getFinalizedBlockNumber).toHaveBeenCalledTimes(2);
    expect(store.snapshot()).toEqual(terminalSnapshot);
  });

  it("returns a cached Base failure only while the finalized receipt still fails the split check", async () => {
    const original = await makeCall();
    const call: FeeSplitCall = {
      ...original,
      network: "eip155:8453",
      quote: { ...original.quote, chainId: "8453" },
    };
    const actualFeeBreakdown = {
      l2FeeWei: "42000000000000",
      l1FeeWei: "9000000000000",
      operatorFeeWei: "1000000000000",
      totalFeeWei: "52000000000000",
    };
    const failedReceipt = { ...successReceipt(call), logs: [] };
    const store = new InMemoryFeeSplitSettlementStore();
    const legacyChain = makeChain({
      prepare: vi.fn().mockResolvedValue({ serializedTransaction: SERIALIZED_TRANSACTION, plan: makePlan(call) }),
      waitForReceipt: vi.fn().mockResolvedValue(failedReceipt),
      getActualBaseFeeBreakdown: vi.fn().mockResolvedValue(actualFeeBreakdown),
    });
    expect(await new ViemFeeSplitSettlementAdapter(legacyChain, SPLITTER, CIPHER, store, 10).settle(call))
      .toMatchObject({ success: false, errorReason: "splitter_event_mismatch", transaction: TX_HASH });
    const terminalSnapshot = store.snapshot();

    let currentReceipt: SplitterReceipt = failedReceipt;
    const retryChain = makeChain({
      waitForReceipt: vi.fn(async () => currentReceipt),
      getFinalizedBlockNumber: vi.fn().mockResolvedValue(123n),
    });
    const adapter = new ViemFeeSplitSettlementAdapter(retryChain, SPLITTER, CIPHER, store, 10, 1, 10, true);

    expect(await adapter.settle(call)).toMatchObject({
      success: false,
      errorReason: "splitter_event_mismatch",
      transaction: TX_HASH,
    });
    expect(store.snapshot()).toEqual(terminalSnapshot);

    currentReceipt = successReceipt(call);
    expect(await adapter.settle(call)).toMatchObject({
      success: false,
      errorReason: "settlement_pending",
      transaction: TX_HASH,
    });
    expect(retryChain.broadcast).not.toHaveBeenCalled();
    expect(store.snapshot()).toEqual(terminalSnapshot);
  });

  it("revalidates cached confirmed and failed results against canonical blocks on non-Base networks", async () => {
    const original = await makeCall();
    const call: FeeSplitCall = {
      ...original,
      network: "eip155:31337",
      quote: { ...original.quote, chainId: "31337" },
    };

    const confirmedStore = new InMemoryFeeSplitSettlementStore();
    const confirmedChain = makeChain({
      prepare: vi.fn().mockResolvedValue({ serializedTransaction: SERIALIZED_TRANSACTION, plan: makePlan(call) }),
      waitForReceipt: vi.fn().mockResolvedValue(successReceipt(call)),
    });
    expect(await new ViemFeeSplitSettlementAdapter(confirmedChain, SPLITTER, CIPHER, confirmedStore, 10).settle(call))
      .toMatchObject({ success: true, transaction: TX_HASH });
    const confirmedSnapshot = confirmedStore.snapshot();
    const confirmedRetryChain = makeChain({
      waitForReceipt: vi.fn().mockResolvedValue(successReceipt(call)),
      getBlockHash: vi.fn().mockResolvedValue(REORGED_BLOCK_HASH),
    });
    expect(await new ViemFeeSplitSettlementAdapter(confirmedRetryChain, SPLITTER, CIPHER, confirmedStore, 10).settle(call))
      .toMatchObject({ success: false, errorReason: "settlement_pending", transaction: TX_HASH });
    expect(confirmedRetryChain.waitForReceipt).toHaveBeenCalledOnce();
    expect(confirmedRetryChain.broadcast).not.toHaveBeenCalled();
    expect(confirmedStore.snapshot()).toEqual(confirmedSnapshot);

    const failedReceipt = { ...successReceipt(call), logs: [] };
    const failedStore = new InMemoryFeeSplitSettlementStore();
    const failedChain = makeChain({
      prepare: vi.fn().mockResolvedValue({ serializedTransaction: SERIALIZED_TRANSACTION, plan: makePlan(call) }),
      waitForReceipt: vi.fn().mockResolvedValue(failedReceipt),
    });
    expect(await new ViemFeeSplitSettlementAdapter(failedChain, SPLITTER, CIPHER, failedStore, 10).settle(call))
      .toMatchObject({ success: false, errorReason: "splitter_event_mismatch", transaction: TX_HASH });
    const failedSnapshot = failedStore.snapshot();
    const failedRetryChain = makeChain({
      waitForReceipt: vi.fn().mockResolvedValue(failedReceipt),
      getBlockHash: vi.fn().mockResolvedValue(REORGED_BLOCK_HASH),
    });
    expect(await new ViemFeeSplitSettlementAdapter(failedRetryChain, SPLITTER, CIPHER, failedStore, 10).settle(call))
      .toMatchObject({ success: false, errorReason: "settlement_pending", transaction: TX_HASH });
    expect(failedRetryChain.waitForReceipt).toHaveBeenCalledOnce();
    expect(failedRetryChain.broadcast).not.toHaveBeenCalled();
    expect(failedStore.snapshot()).toEqual(failedSnapshot);
  });

  it("fails closed when the finalized block has a malformed hash", async () => {
    const original = await makeCall();
    const call: FeeSplitCall = {
      ...original,
      network: "eip155:8453",
      quote: { ...original.quote, chainId: "8453" },
    };
    const finalizedHeadClient = createViemFeeSplitChainClient({
      publicClient: {
        getBlock: vi.fn().mockResolvedValue({ number: 123n, hash: "0xnot-a-valid-block-hash" }),
      },
      walletClient: {},
      relayerAddress: BUYER_ACCOUNT.address,
      splitterAddress: SPLITTER,
    });
    const chain = makeChain({
      prepare: vi.fn().mockResolvedValue({ serializedTransaction: SERIALIZED_TRANSACTION, plan: makePlan(call) }),
      waitForReceipt: vi.fn().mockResolvedValue(successReceipt(call)),
      getFinalizedBlockNumber: vi.fn(() => finalizedHeadClient.getFinalizedBlockNumber!()),
    });
    const store = new InMemoryFeeSplitSettlementStore();
    const adapter = new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store, 10, 1, 10, true);

    await expect(finalizedHeadClient.getFinalizedBlockNumber!()).rejects.toThrow();
    expect(await adapter.settle(call)).toMatchObject({
      success: false,
      errorReason: "settlement_pending",
      transaction: TX_HASH,
    });
    expect(store.snapshot()).toMatchObject([{ status: "submitted", transaction: TX_HASH }]);
    expect(chain.broadcast).toHaveBeenCalledOnce();
  });

  it("recovers a crash after prepared but before broadcast by rebroadcasting only the saved bytes", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const firstProcessChain = makeChain({ broadcast: vi.fn().mockRejectedValue(new Error("crash before RPC submission")) });
    const firstProcess = new ViemFeeSplitSettlementAdapter(firstProcessChain, SPLITTER, CIPHER, store, 10);

    const initial = await firstProcess.settle(call);
    expect(initial).toMatchObject({ errorReason: "settlement_pending", transaction: TX_HASH });
    expect(store.snapshot()).toMatchObject([{ status: "prepared", transaction: TX_HASH }]);

    const restartedChain = makeChain({
      waitForReceipt: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(successReceipt(call)),
    });
    const restartedProcess = new ViemFeeSplitSettlementAdapter(restartedChain, SPLITTER, CIPHER, store, 10);
    const pending = await restartedProcess.settle(call);
    expect(pending).toMatchObject({ errorReason: "settlement_pending", transaction: TX_HASH });
    expect(restartedChain.prepare).not.toHaveBeenCalled();
    expect(restartedChain.broadcast).toHaveBeenCalledExactlyOnceWith(SERIALIZED_TRANSACTION);

    const final = await new ViemFeeSplitSettlementAdapter(restartedChain, SPLITTER, CIPHER, store, 10).settle(call);
    expect(final).toMatchObject({ success: true, transaction: TX_HASH });
    expect(restartedChain.broadcast).toHaveBeenCalledTimes(1);
  });

  it("keeps an old hashless unknown row blocked across adapter restarts", async () => {
    const call = await makeCall();
    const store = new InMemoryFeeSplitSettlementStore();
    const reservation = await store.reserve(call);
    if (reservation.kind !== "reserved") throw new Error("Expected reservation");
    await store.markSubmissionUnknown({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      reservationToken: reservation.reservationToken,
      result: {
        success: false,
        transaction: "",
        network: NETWORK,
        errorReason: "settlement_status_unknown",
        errorMessage: "Legacy row without a durable signed transaction",
      },
    });
    const chain = makeChain();

    const result = await new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store).settle(call);

    expect(result).toMatchObject({ errorReason: "settlement_status_unknown", transaction: "" });
    expect(chain.prepare).not.toHaveBeenCalled();
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  it("fails closed on a reserved row with a transaction hash without touching the chain or row", async () => {
    const call = await makeCall();
    const baseStore = new InMemoryFeeSplitSettlementStore();
    const reservation = await baseStore.reserve(call);
    if (reservation.kind !== "reserved") throw new Error("Expected reservation");
    const record = { ...reservation.record, transaction: TX_HASH };
    const original = structuredClone(record);
    const store = {
      get: vi.fn().mockResolvedValue(record),
      reserve: vi.fn().mockResolvedValue({ kind: "existing", record }),
    } as unknown as FeeSplitSettlementStore;
    const chain = makeChain();
    const adapter = new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER, store);

    await expect(adapter.simulate(call)).rejects.toBeInstanceOf(FeeSplitSettlementStateInconsistentError);
    expect(chain.simulate).not.toHaveBeenCalled();

    const result = await adapter.settle(call);

    expect(result).toMatchObject({ success: false, transaction: TX_HASH, errorReason: "settlement_state_inconsistent" });
    expect(chain.waitForReceipt).not.toHaveBeenCalled();
    expect(chain.lookupBySenderAndNonce).not.toHaveBeenCalled();
    expect(chain.prepare).not.toHaveBeenCalled();
    expect(chain.broadcast).not.toHaveBeenCalled();
    expect(record).toEqual(original);
  });

  it("retains the hash and refuses a second split if the receipt event does not match", async () => {
    const call = await makeCall();
    const chain = makeChain({
      waitForReceipt: vi.fn().mockResolvedValue({
        status: "success", logs: [], blockNumber: 123n, blockHash: BLOCK_HASH,
      }),
    });
    const adapter = new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER);

    const first = await adapter.settle(call);
    const second = await adapter.settle(call);

    expect(first).toMatchObject({ success: false, errorReason: "splitter_event_mismatch", transaction: TX_HASH });
    expect(second).toMatchObject({ success: false, errorReason: "splitter_event_mismatch", transaction: TX_HASH });
    expect(chain.broadcast).toHaveBeenCalledTimes(1);
  });

  it("does not prepare or broadcast if contract simulation fails", async () => {
    const call = await makeCall();
    const chain = makeChain({ simulate: vi.fn().mockRejectedValue(new Error("contract simulation reverted")) });
    const adapter = new ViemFeeSplitSettlementAdapter(chain, SPLITTER, CIPHER);

    const result = await adapter.settle(call);
    expect(result).toMatchObject({ success: false, errorReason: "splitter_simulation_failed", transaction: "" });
    expect(chain.prepare).not.toHaveBeenCalled();
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  it("builds a signed EIP-1559 transaction locally and broadcasts the same serialized bytes", async () => {
    const call = await makeCall();
    const preparedRequest = {
      account: BUYER_ACCOUNT.address,
      chainId: Number(call.quote.chainId),
      nonce: 7,
      to: SPLITTER,
      data: "0xabcd" as Hex,
      value: 0n,
      gas: 500_000n,
      type: "eip1559",
      maxFeePerGas: 1_000_000_000n,
      maxPriorityFeePerGas: 100_000_000n,
    };
    const simulateContract = vi.fn().mockResolvedValue({ request: { functionName: "splitAndSettle" } });
    const prepareTransactionRequest = vi.fn().mockResolvedValue(preparedRequest);
    const signTransaction = vi.fn().mockResolvedValue(SERIALIZED_TRANSACTION);
    const sendRawTransaction = vi.fn().mockResolvedValue(TX_HASH);
    const getBlockNumber = vi.fn().mockResolvedValue(200n);
    const getBlock = vi.fn(async (args: { blockNumber?: bigint; blockTag?: "finalized" }) =>
      args.blockTag === "finalized" ? { hash: BLOCK_HASH, number: 199n } : { hash: BLOCK_HASH });
    const chain = createViemFeeSplitChainClient({
      publicClient: {
        simulateContract,
        waitForTransactionReceipt: vi.fn().mockResolvedValue({ status: "success", logs: [] }),
        getBlockNumber,
        getBlock,
      },
      walletClient: { account: BUYER_ACCOUNT, prepareTransactionRequest, signTransaction, sendRawTransaction },
      relayerAddress: BUYER_ACCOUNT.address,
      splitterAddress: SPLITTER,
    });

    const simulated = await chain.simulate(call);
    const prepared = await chain.prepare(simulated);
    const broadcastHash = await chain.broadcast(prepared.serializedTransaction);

    expect(simulateContract).toHaveBeenCalledWith(expect.objectContaining({ address: SPLITTER, functionName: "splitAndSettle" }));
    const simulatedArguments = simulateContract.mock.calls[0]?.[0] as { args: readonly unknown[] };
    const expectedData = encodeFunctionData({
      abi: NETTHOUSE_FEE_SPLITTER_ABI,
      functionName: "splitAndSettle",
      args: simulatedArguments.args as never,
    });
    expect(simulated).toMatchObject({ account: BUYER_ACCOUNT.address, to: SPLITTER, data: expectedData, value: 0n });
    expect(prepareTransactionRequest).toHaveBeenCalledExactlyOnceWith({
      account: BUYER_ACCOUNT.address,
      to: SPLITTER,
      data: expectedData,
      value: 0n,
    });
    expect(signTransaction).toHaveBeenCalledWith({
      ...preparedRequest,
      account: BUYER_ACCOUNT,
    });
    expect(prepared.plan).toMatchObject({
      chainId: Number(call.quote.chainId),
      nonce: 7,
      relayerAddress: BUYER_ACCOUNT.address.toLowerCase(),
      to: SPLITTER.toLowerCase(),
      value: "0",
      dataHash: keccak256("0xabcd"),
      gas: "500000",
      type: "eip1559",
    });
    expect(sendRawTransaction).toHaveBeenCalledExactlyOnceWith({ serializedTransaction: SERIALIZED_TRANSACTION });
    expect(broadcastHash).toBe(TX_HASH);
    expect(await chain.getCurrentBlockNumber()).toBe(200n);
    expect(await chain.getBlockHash(123n)).toBe(BLOCK_HASH);
    expect(await chain.getFinalizedBlockNumber?.()).toBe(199n);
    expect(getBlockNumber).toHaveBeenCalledExactlyOnceWith({ cacheTime: 0 });
    expect(getBlock).toHaveBeenCalledWith({ blockNumber: 123n });
    expect(getBlock).toHaveBeenCalledWith({ blockTag: "finalized" });
  });

  it("refuses to sign through a JSON-RPC account instead of the configured local relayer", async () => {
    const preparedRequest = {
      chainId: 8453,
      nonce: 7,
      to: SPLITTER,
      data: "0xabcd" as Hex,
      value: 0n,
      gas: 500_000n,
      type: "eip1559",
      maxFeePerGas: 1_000_000_000n,
      maxPriorityFeePerGas: 100_000_000n,
    };
    const prepareTransactionRequest = vi.fn().mockResolvedValue(preparedRequest);
    const signTransaction = vi.fn();
    const chain = createViemFeeSplitChainClient({
      publicClient: {},
      walletClient: {
        account: { address: BUYER_ACCOUNT.address, type: "json-rpc" },
        prepareTransactionRequest,
        signTransaction,
      },
      relayerAddress: BUYER_ACCOUNT.address,
      splitterAddress: SPLITTER,
    });

    await expect(chain.prepare({ to: SPLITTER })).rejects.toThrow(
      "Viem wallet client is not configured with the local relayer account",
    );
    expect(prepareTransactionRequest).toHaveBeenCalledOnce();
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it("contains the immutable splitter ABI event layout expected by the contract", () => {
    const event = NETTHOUSE_FEE_SPLITTER_ABI.find((entry) => entry.type === "event");
    expect(event?.name).toBe("PaymentSplit");
    expect(event?.inputs.map((input) => input.name)).toEqual([
      "payer", "seller", "feeRecipient", "token", "gross", "fee", "sellerNet", "quoteId", "resourceHash", "policyHash",
    ]);
  });
});
