import { beforeEach, describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => {
  const client = {
    getChainId: vi.fn(),
    getTransaction: vi.fn(),
    getTransactionReceipt: vi.fn(),
  };
  return {
    state: {
      client,
      createPublicClient: vi.fn(() => client),
      http: vi.fn((url: string) => url),
    },
  };
});

vi.mock("viem", () => ({
  createPublicClient: state.createPublicClient,
  http: state.http,
}));

vi.mock("viem/chains", () => ({ base: { id: 8453 } }));

import {
  BASE_USDC_ADDRESS,
  verifyBaseUsdcCommissionTransfer,
} from "../src/lib/commission-verification.js";

const TX_HASH = `0x${"a".repeat(64)}`;
const SELLER = "0x1111111111111111111111111111111111111111";
const FEE = "0x2222222222222222222222222222222222222222";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const AMOUNT = 12_345n;

function topic(address: string) {
  return `0x${address.slice(2).toLowerCase().padStart(64, "0")}`;
}

function matchingTransfer(amount = AMOUNT) {
  return {
    address: BASE_USDC_ADDRESS,
    topics: [TRANSFER_TOPIC, topic(SELLER), topic(FEE)],
    data: `0x${amount.toString(16)}`,
  };
}

function baseInput(overrides: Partial<Parameters<typeof verifyBaseUsdcCommissionTransfer>[0]> = {}) {
  return {
    txHash: TX_HASH,
    sellerAddress: SELLER,
    feeAddress: FEE,
    amountRaw: AMOUNT,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.client.getChainId.mockResolvedValue(8453);
  state.client.getTransaction.mockResolvedValue({
    hash: TX_HASH,
    from: SELLER,
    to: BASE_USDC_ADDRESS,
  });
  state.client.getTransactionReceipt.mockResolvedValue({
    transactionHash: TX_HASH,
    status: "success",
    blockNumber: 123n,
    logs: [matchingTransfer()],
  });
});

describe("Base USDC commission transfer verifier", () => {
  it("accepts a successful Base USDC transfer for the exact amount and addresses", async () => {
    const result = await verifyBaseUsdcCommissionTransfer(baseInput());

    expect(result).toEqual({ verified: true, blockNumber: "123" });
    expect(state.client.getChainId).toHaveBeenCalledOnce();
    expect(state.client.getTransaction).toHaveBeenCalledOnce();
    expect(state.client.getTransactionReceipt).toHaveBeenCalledOnce();
  });

  it("rejects malformed input before making an RPC request", async () => {
    const result = await verifyBaseUsdcCommissionTransfer(baseInput({ txHash: "not-a-hash" }));

    expect(result).toEqual({ verified: false, reason: "INVALID_INPUT" });
    expect(state.createPublicClient).not.toHaveBeenCalled();
  });

  it("rejects an RPC endpoint that is not Base mainnet", async () => {
    state.client.getChainId.mockResolvedValue(84532);

    const result = await verifyBaseUsdcCommissionTransfer(baseInput());

    expect(result).toEqual({ verified: false, reason: "WRONG_CHAIN" });
    expect(state.client.getTransaction).not.toHaveBeenCalled();
  });

  it("fails closed when the transaction is not found or not yet confirmed", async () => {
    state.client.getTransaction.mockRejectedValueOnce(new Error("Transaction not found"));
    const missing = await verifyBaseUsdcCommissionTransfer(baseInput());
    expect(missing).toEqual({ verified: false, reason: "TRANSACTION_NOT_FOUND" });

    state.client.getTransaction.mockResolvedValue({ hash: TX_HASH, from: SELLER, to: BASE_USDC_ADDRESS });
    state.client.getTransactionReceipt.mockRejectedValueOnce(new Error("Transaction receipt not found"));
    const pending = await verifyBaseUsdcCommissionTransfer(baseInput());
    expect(pending).toEqual({ verified: false, reason: "TRANSACTION_NOT_CONFIRMED" });
  });

  it("rejects a reverted transaction", async () => {
    state.client.getTransactionReceipt.mockResolvedValue({
      transactionHash: TX_HASH,
      status: "reverted",
      blockNumber: 123n,
      logs: [matchingTransfer()],
    });

    const result = await verifyBaseUsdcCommissionTransfer(baseInput());

    expect(result).toEqual({ verified: false, reason: "TRANSACTION_REVERTED" });
  });

  it("rejects a transaction sent to a different token contract", async () => {
    state.client.getTransaction.mockResolvedValue({ hash: TX_HASH, from: SELLER, to: FEE });

    const result = await verifyBaseUsdcCommissionTransfer(baseInput());

    expect(result).toEqual({ verified: false, reason: "WRONG_TOKEN" });
  });

  it("rejects a transfer submitted by a different sender", async () => {
    state.client.getTransaction.mockResolvedValue({
      hash: TX_HASH,
      from: "0x3333333333333333333333333333333333333333",
      to: BASE_USDC_ADDRESS,
    });

    const result = await verifyBaseUsdcCommissionTransfer(baseInput());

    expect(result).toEqual({ verified: false, reason: "WRONG_SENDER" });
  });

  it("rejects underpayment and overpayment", async () => {
    state.client.getTransactionReceipt.mockResolvedValue({
      transactionHash: TX_HASH,
      status: "success",
      blockNumber: 123n,
      logs: [matchingTransfer(AMOUNT - 1n)],
    });
    const underpaid = await verifyBaseUsdcCommissionTransfer(baseInput());
    expect(underpaid).toEqual({ verified: false, reason: "TRANSFER_AMOUNT_MISMATCH" });

    state.client.getTransactionReceipt.mockResolvedValue({
      transactionHash: TX_HASH,
      status: "success",
      blockNumber: 123n,
      logs: [matchingTransfer(AMOUNT + 1n)],
    });
    const overpaid = await verifyBaseUsdcCommissionTransfer(baseInput());
    expect(overpaid).toEqual({ verified: false, reason: "TRANSFER_AMOUNT_MISMATCH" });
  });

  it("does not count a transfer with the wrong recipient, sender, or token log", async () => {
    state.client.getTransactionReceipt.mockResolvedValue({
      transactionHash: TX_HASH,
      status: "success",
      blockNumber: 123n,
      logs: [
        {
          ...matchingTransfer(),
          topics: [TRANSFER_TOPIC, topic(SELLER), topic("0x4444444444444444444444444444444444444444")],
        },
        {
          ...matchingTransfer(),
          address: FEE,
        },
      ],
    });

    const result = await verifyBaseUsdcCommissionTransfer(baseInput());

    expect(result).toEqual({ verified: false, reason: "TRANSFER_AMOUNT_MISMATCH" });
  });

  it("propagates non-not-found RPC errors so the API can fail closed", async () => {
    state.client.getChainId.mockRejectedValue(new Error("RPC timeout"));

    await expect(verifyBaseUsdcCommissionTransfer(baseInput())).rejects.toThrow("RPC timeout");
  });
});
