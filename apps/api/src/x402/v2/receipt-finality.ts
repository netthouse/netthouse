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

/**
 * Re-check receipt finality until it is reached or the short HTTP-path wait budget expires.
 * RPC errors are retried within the same budget; reorgs and invalid receipts fail immediately.
 */
export async function waitForFeeSplitReceiptFinality(input: {
  reader: FeeSplitReceiptFinalityReader;
  receipt: { blockNumber?: bigint; blockHash?: Hex };
  confirmationsRequired: number;
  requestTimeoutMs: number;
  waitTimeoutMs: number;
  pollIntervalMs?: number;
  requireFinalizedBlock?: boolean;
}): Promise<FeeSplitReceiptFinalityOutcome> {
  const { requestTimeoutMs, waitTimeoutMs } = input;
  const pollIntervalMs = input.pollIntervalMs ?? 250;
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 120_000) {
    throw new TypeError("Invalid finality RPC timeout");
  }
  if (!Number.isSafeInteger(waitTimeoutMs) || waitTimeoutMs < 0 || waitTimeoutMs > 120_000) {
    throw new TypeError("Invalid finality polling timeout");
  }
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1 || pollIntervalMs > 10_000) {
    throw new TypeError("Invalid finality polling interval");
  }

  if (waitTimeoutMs === 0) {
    return verifyFeeSplitReceiptFinality({
      reader: input.reader,
      receipt: input.receipt,
      confirmationsRequired: input.confirmationsRequired,
      timeoutMs: requestTimeoutMs,
      ...(input.requireFinalizedBlock ? { requireFinalizedBlock: true } : {}),
    });
  }

  const deadline = Date.now() + waitTimeoutMs;
  let outcome: FeeSplitReceiptFinalityOutcome;
  while (true) {
    const remainingMs = Math.max(1, deadline - Date.now());
    outcome = await verifyFeeSplitReceiptFinality({
      reader: input.reader,
      receipt: input.receipt,
      confirmationsRequired: input.confirmationsRequired,
      timeoutMs: Math.min(requestTimeoutMs, remainingMs),
      ...(input.requireFinalizedBlock ? { requireFinalizedBlock: true } : {}),
    });
    if (outcome.status === "finalized" || outcome.status === "reorged" || outcome.status === "invalid_receipt") {
      return outcome;
    }
    if (Date.now() >= deadline) return outcome;
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, deadline - Date.now())));
  }
}
