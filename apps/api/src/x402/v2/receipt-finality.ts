import type { Hex } from "viem";

export interface FeeSplitReceiptFinalityReader {
  getCurrentBlockNumber(): Promise<bigint>;
  getBlockHash(blockNumber: bigint): Promise<Hex | null>;
  getFinalizedBlockNumber?(): Promise<bigint>;
}

export type FeeSplitReceiptFinalityOutcome =
  | { status: "finalized"; confirmations: bigint }
  | { status: "awaiting_confirmations"; confirmations: bigint }
  | { status: "reorged" }
  | { status: "invalid_receipt" }
  | { status: "provider_error" };

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Receipt finality RPC timeout")), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function verifyFeeSplitReceiptFinality(input: {
  reader: FeeSplitReceiptFinalityReader;
  receipt: { blockNumber?: bigint; blockHash?: Hex };
  confirmationsRequired: number;
  timeoutMs?: number;
  requireFinalizedBlock?: boolean;
}): Promise<FeeSplitReceiptFinalityOutcome> {
  const { receipt, confirmationsRequired } = input;
  const timeoutMs = input.timeoutMs ?? 5_000;
  if (!Number.isSafeInteger(confirmationsRequired) || confirmationsRequired < 1 || confirmationsRequired > 100_000) {
    throw new TypeError("Invalid confirmation depth");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new TypeError("Invalid finality RPC timeout");
  }
  if (
    receipt.blockNumber === undefined || receipt.blockNumber < 0n ||
    typeof receipt.blockHash !== "string" || !/^0x[a-f0-9]{64}$/i.test(receipt.blockHash)
  ) return { status: "invalid_receipt" };

  let head: bigint;
  let canonicalBlockHash: Hex | null;
  let finalizedBlockNumber: bigint | undefined;
  try {
    const finalizedBlockPromise: Promise<bigint | undefined> = input.requireFinalizedBlock
      ? typeof input.reader.getFinalizedBlockNumber === "function"
        ? input.reader.getFinalizedBlockNumber()
        : Promise.reject(new Error("Finalized block reader is unavailable"))
      : Promise.resolve(undefined);
    [head, canonicalBlockHash, finalizedBlockNumber] = await withTimeout(Promise.all([
      input.reader.getCurrentBlockNumber(),
      input.reader.getBlockHash(receipt.blockNumber),
      finalizedBlockPromise,
    ]), timeoutMs);
  } catch {
    return { status: "provider_error" };
  }
  if (typeof head !== "bigint" || head < 0n || (canonicalBlockHash !== null &&
    (typeof canonicalBlockHash !== "string" || !/^0x[a-f0-9]{64}$/i.test(canonicalBlockHash))) ||
    (input.requireFinalizedBlock &&
      (typeof finalizedBlockNumber !== "bigint" || finalizedBlockNumber < 0n))) {
    return { status: "provider_error" };
  }
  if (canonicalBlockHash === null) return { status: "provider_error" };
  if (canonicalBlockHash.toLowerCase() !== receipt.blockHash.toLowerCase()) return { status: "reorged" };
  if (head < receipt.blockNumber) return { status: "awaiting_confirmations", confirmations: 0n };

  const confirmations = head - receipt.blockNumber + 1n;
  return confirmations >= BigInt(confirmationsRequired) &&
    (!input.requireFinalizedBlock || receipt.blockNumber <= finalizedBlockNumber!)
    ? { status: "finalized", confirmations }
    : { status: "awaiting_confirmations", confirmations };
}
