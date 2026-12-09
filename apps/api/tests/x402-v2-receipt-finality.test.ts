import { describe, expect, it, vi } from "vitest";
import type { Hex } from "viem";
import { verifyFeeSplitReceiptFinality } from "../src/x402/v2/receipt-finality.js";

const RECEIPT_HASH = `0x${"a".repeat(64)}` as Hex;
const CANONICAL_HASH = `0x${"b".repeat(64)}` as Hex;
const RECEIPT = { blockNumber: 123n, blockHash: CANONICAL_HASH };

function makeReader(overrides: {
  getCurrentBlockNumber?: () => Promise<bigint>;
  getBlockHash?: (blockNumber: bigint) => Promise<Hex | null>;
  getFinalizedBlockNumber?: () => Promise<bigint>;
} = {}) {
  return {
    getCurrentBlockNumber: overrides.getCurrentBlockNumber ?? vi.fn().mockResolvedValue(124n),
    getBlockHash: overrides.getBlockHash ?? vi.fn().mockResolvedValue(CANONICAL_HASH),
    getFinalizedBlockNumber: overrides.getFinalizedBlockNumber ?? vi.fn().mockResolvedValue(123n),
  };
}

describe("fee-split receipt finality", () => {
  it("holds a receipt pending until the configured confirmation depth is reached", async () => {
    const result = await verifyFeeSplitReceiptFinality({
      reader: makeReader(),
      receipt: RECEIPT,
      confirmationsRequired: 3,
    });

    expect(result).toEqual({ status: "awaiting_confirmations", confirmations: 2n });
  });

  it("finalizes only after enough confirmations and a matching canonical block hash", async () => {
    const result = await verifyFeeSplitReceiptFinality({
      reader: makeReader({ getCurrentBlockNumber: async () => 125n }),
      receipt: RECEIPT,
      confirmationsRequired: 3,
    });

    expect(result).toEqual({ status: "finalized", confirmations: 3n });
  });

  it("keeps a canonical, sufficiently confirmed receipt pending while it is above the finalized head", async () => {
    const result = await verifyFeeSplitReceiptFinality({
      reader: makeReader({
        getCurrentBlockNumber: async () => 130n,
        getFinalizedBlockNumber: async () => 122n,
      }),
      receipt: RECEIPT,
      confirmationsRequired: 3,
      requireFinalizedBlock: true,
    });

    expect(result).toEqual({ status: "awaiting_confirmations", confirmations: 8n });
  });

  it.each([123n, 124n])("finalizes a canonical receipt at or below finalized height %s", async (finalizedHead) => {
    const result = await verifyFeeSplitReceiptFinality({
      reader: makeReader({
        getCurrentBlockNumber: async () => 130n,
        getFinalizedBlockNumber: async () => finalizedHead,
      }),
      receipt: RECEIPT,
      confirmationsRequired: 3,
      requireFinalizedBlock: true,
    });

    expect(result).toEqual({ status: "finalized", confirmations: 8n });
  });

  it("detects a reorg by comparing the receipt block hash with the canonical hash", async () => {
    const getBlockHash = vi.fn().mockResolvedValue(RECEIPT_HASH);
    const result = await verifyFeeSplitReceiptFinality({
      reader: makeReader({ getCurrentBlockNumber: async () => 130n, getBlockHash }),
      receipt: RECEIPT,
      confirmationsRequired: 3,
    });

    expect(result).toEqual({ status: "reorged" });
    expect(getBlockHash).toHaveBeenCalledExactlyOnceWith(123n);
  });

  it("does not finalize a receipt without block number and hash", async () => {
    const reader = makeReader();
    const result = await verifyFeeSplitReceiptFinality({
      reader,
      receipt: {},
      confirmationsRequired: 1,
    });

    expect(result).toEqual({ status: "invalid_receipt" });
    expect(reader.getCurrentBlockNumber).not.toHaveBeenCalled();
    expect(reader.getBlockHash).not.toHaveBeenCalled();
  });

  it("fails closed when the canonical block is unavailable or the provider errors", async () => {
    const missingBlock = await verifyFeeSplitReceiptFinality({
      reader: makeReader({ getBlockHash: async () => null }),
      receipt: RECEIPT,
      confirmationsRequired: 1,
    });
    const providerFailure = await verifyFeeSplitReceiptFinality({
      reader: makeReader({ getCurrentBlockNumber: async () => { throw new Error("RPC failure"); } }),
      receipt: RECEIPT,
      confirmationsRequired: 1,
    });

    expect(missingBlock).toEqual({ status: "provider_error" });
    expect(providerFailure).toEqual({ status: "provider_error" });
  });

  it("fails closed when a required finalized-block reader is missing or errors", async () => {
    const missingReader = makeReader();
    delete (missingReader as { getFinalizedBlockNumber?: () => Promise<bigint> }).getFinalizedBlockNumber;
    const missing = await verifyFeeSplitReceiptFinality({
      reader: missingReader,
      receipt: RECEIPT,
      confirmationsRequired: 1,
      requireFinalizedBlock: true,
    });
    const providerFailure = await verifyFeeSplitReceiptFinality({
      reader: makeReader({ getFinalizedBlockNumber: async () => { throw new Error("finalized tag unavailable"); } }),
      receipt: RECEIPT,
      confirmationsRequired: 1,
      requireFinalizedBlock: true,
    });

    expect(missing).toEqual({ status: "provider_error" });
    expect(providerFailure).toEqual({ status: "provider_error" });
  });

  it("fails closed when finality RPC calls do not complete before the timeout", async () => {
    const result = await verifyFeeSplitReceiptFinality({
      reader: makeReader({ getCurrentBlockNumber: () => new Promise<bigint>(() => {}) }),
      receipt: RECEIPT,
      confirmationsRequired: 1,
      timeoutMs: 5,
    });

    expect(result).toEqual({ status: "provider_error" });
  });
});
