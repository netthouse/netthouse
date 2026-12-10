import { keccak256, toHex, type Address, type Hex } from "viem";
import type { FeeSplitTransactionPlan } from "./settlement-store.js";

export interface FeeSplitObservedTransaction {
  hash: Hex;
  chainId: number;
  from: Address;
  nonce: number;
  to: Address | null;
  value: bigint;
  input: Hex;
}

export type FeeSplitSenderNonceLookupOutcome =
  | { status: "found"; transaction: FeeSplitObservedTransaction }
  | { status: "not_found" }
  | { status: "unsupported" }
  | { status: "provider_error" };

interface SenderNonceRpcPort {
  request(args: { method: string; params: unknown[] }): Promise<unknown>;
  getTransaction(args: { hash: Hex }): Promise<unknown>;
  getChainId(): Promise<number>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseQuantity(value: unknown): bigint | undefined {
  try {
    if (typeof value === "bigint" && value >= 0n) return value;
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
    if (typeof value === "string" && (/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value) || /^(0|[1-9][0-9]*)$/.test(value))) {
      return BigInt(value);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function parseObservedTransaction(value: unknown, fallbackChainId: number): FeeSplitObservedTransaction | undefined {
  if (!isObject(value)) return undefined;
  const hash = value.hash;
  const from = value.from;
  const to = value.to;
  const nonceValue = parseQuantity(value.nonce);
  const valueValue = parseQuantity(value.value);
  const chainIdValue = parseQuantity(value.chainId) ?? BigInt(fallbackChainId);
  const input = value.input ?? value.data;
  if (
    typeof hash !== "string" || !/^0x[a-f0-9]{64}$/i.test(hash) ||
    typeof from !== "string" || !/^0x[a-f0-9]{40}$/i.test(from) ||
    (to !== null && (typeof to !== "string" || !/^0x[a-f0-9]{40}$/i.test(to))) ||
    nonceValue === undefined || nonceValue > BigInt(Number.MAX_SAFE_INTEGER) ||
    valueValue === undefined ||
    chainIdValue < 1n || chainIdValue > BigInt(Number.MAX_SAFE_INTEGER) ||
    typeof input !== "string" || !/^0x(?:[a-f0-9]{2})*$/i.test(input)
  ) return undefined;
  return {
    hash: hash.toLowerCase() as Hex,
    chainId: Number(chainIdValue),
    from: from.toLowerCase() as Address,
    nonce: Number(nonceValue),
    to: to === null ? null : to.toLowerCase() as Address,
    value: valueValue,
    input: input.toLowerCase() as Hex,
  };
}

function errorFields(error: unknown, depth = 0): Array<{ code?: unknown; message?: string }> {
  if (depth > 4 || !isObject(error)) return [];
  const messages = [error.message, error.shortMessage].filter((message): message is string => typeof message === "string");
  const current = {
    ...(Object.prototype.hasOwnProperty.call(error, "code") ? { code: error.code } : {}),
    ...(messages.length > 0 ? { message: messages.join(" ") } : {}),
  };
  const nested = error.cause === undefined ? [] : errorFields(error.cause, depth + 1);
  return [current, ...nested];
}

function isUnsupportedMethod(error: unknown): boolean {
  return errorFields(error).some(({ code, message }) =>
    code === -32601 || (typeof message === "string" &&
      /(?:(?:method|rpc).*(?:not found|not available|unsupported|does not exist)|unsupported (?:rpc )?method)/i.test(message)),
  );
}

/**
 * Adapt a provider's eth_getTransactionBySenderAndNonce capability to explicit outcomes.
 * A null response is only endpoint-local not-found; all malformed/inconsistent responses fail closed.
 */
export function createFeeSplitSenderNonceLookup(publicClient: unknown): (
  relayerAddress: Address,
  nonce: number,
) => Promise<FeeSplitSenderNonceLookupOutcome> {
  const rpc = publicClient as SenderNonceRpcPort;
  return async (relayerAddress, nonce) => {
    if (!/^0x[a-f0-9]{40}$/i.test(relayerAddress) || !Number.isSafeInteger(nonce) || nonce < 0) {
      return { status: "provider_error" };
    }

    let result: unknown;
    try {
      result = await rpc.request({
        method: "eth_getTransactionBySenderAndNonce",
        params: [relayerAddress, toHex(BigInt(nonce))],
      });
    } catch (error) {
      return isUnsupportedMethod(error) ? { status: "unsupported" } : { status: "provider_error" };
    }
    if (result === null) return { status: "not_found" };

    const resultObject = isObject(result) ? result : undefined;
    const resultHash = typeof result === "string"
      ? result
      : typeof resultObject?.hash === "string" ? resultObject.hash : undefined;
    if (!resultHash || !/^0x[a-f0-9]{64}$/i.test(resultHash)) return { status: "provider_error" };

    let candidate: unknown = resultObject;
    const candidateObject = isObject(candidate) ? candidate : undefined;
    const hasCompleteFields = candidateObject !== undefined &&
      ["from", "nonce", "to", "value"].every((field) => field in candidateObject) &&
      ("input" in candidateObject || "data" in candidateObject);
    if (!hasCompleteFields) {
      try {
        candidate = await rpc.getTransaction({ hash: resultHash.toLowerCase() as Hex });
      } catch {
        return { status: "provider_error" };
      }
    }
    if (!candidate) return { status: "provider_error" };

    let chainId: number;
    try {
      chainId = await rpc.getChainId();
    } catch {
      return { status: "provider_error" };
    }
    if (!Number.isSafeInteger(chainId) || chainId < 1) return { status: "provider_error" };

    const transaction = parseObservedTransaction(candidate, chainId);
    if (!transaction || transaction.chainId !== chainId || transaction.hash.toLowerCase() !== resultHash.toLowerCase()) {
      return { status: "provider_error" };
    }
    return { status: "found", transaction };
  };
}

export function matchesFeeSplitTransactionPlan(
  transaction: FeeSplitObservedTransaction,
  expectedHash: Hex,
  plan: FeeSplitTransactionPlan,
): boolean {
  return transaction.hash.toLowerCase() === expectedHash.toLowerCase() &&
    transaction.chainId === plan.chainId &&
    transaction.from.toLowerCase() === plan.relayerAddress.toLowerCase() &&
    transaction.nonce === plan.nonce &&
    transaction.to?.toLowerCase() === plan.to.toLowerCase() &&
    transaction.value.toString() === plan.value &&
    transaction.input.length > 0 &&
    keccak256(transaction.input).toLowerCase() === plan.dataHash.toLowerCase();
}
