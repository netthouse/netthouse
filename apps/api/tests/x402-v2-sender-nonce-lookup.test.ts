import { describe, expect, it, vi } from "vitest";
import { type Hex } from "viem";
import { BUYER_ACCOUNT, SPLITTER } from "./fixtures/x402-v2.js";
import { createFeeSplitSenderNonceLookup } from "../src/x402/v2/sender-nonce-lookup.js";

const TX_HASH = `0x${"a".repeat(64)}` as Hex;
const OBSERVED_TRANSACTION = {
  hash: TX_HASH,
  chainId: 84532,
  from: BUYER_ACCOUNT.address.toLowerCase() as `0x${string}`,
  nonce: 2,
  to: SPLITTER,
  value: 0n,
  input: "0x1234" as Hex,
};

function makeRpc(overrides: Record<string, unknown> = {}) {
  return {
    request: vi.fn().mockResolvedValue(TX_HASH),
    getTransaction: vi.fn().mockResolvedValue(OBSERVED_TRANSACTION),
    getChainId: vi.fn().mockResolvedValue(84532),
    ...overrides,
  };
}

describe("sender+nonce provider lookup adapter", () => {
  it("resolves a provider-returned hash into a normalized transaction", async () => {
    const rpc = makeRpc();
    const lookup = createFeeSplitSenderNonceLookup(rpc);

    const result = await lookup(BUYER_ACCOUNT.address, 2);

    expect(result).toEqual({ status: "found", transaction: OBSERVED_TRANSACTION });
    expect(rpc.request).toHaveBeenCalledExactlyOnceWith({
      method: "eth_getTransactionBySenderAndNonce",
      params: [BUYER_ACCOUNT.address, "0x2"],
    });
    expect(rpc.getTransaction).toHaveBeenCalledExactlyOnceWith({ hash: TX_HASH });
    expect(rpc.getChainId).toHaveBeenCalledOnce();
  });

  it("treats JSON-RPC null as endpoint-local not-found without claiming global absence", async () => {
    const rpc = makeRpc({ request: vi.fn().mockResolvedValue(null) });
    const result = await createFeeSplitSenderNonceLookup(rpc)(BUYER_ACCOUNT.address, 2);

    expect(result).toEqual({ status: "not_found" });
    expect(rpc.getTransaction).not.toHaveBeenCalled();
    expect(rpc.getChainId).not.toHaveBeenCalled();
  });

  it("distinguishes an unsupported RPC method from not-found", async () => {
    const rpc = makeRpc({ request: vi.fn().mockRejectedValue({ code: -32601, message: "Method not found" }) });
    const result = await createFeeSplitSenderNonceLookup(rpc)(BUYER_ACCOUNT.address, 2);

    expect(result).toEqual({ status: "unsupported" });
    expect(rpc.getTransaction).not.toHaveBeenCalled();

    const wrappedRpc = makeRpc({
      request: vi.fn().mockRejectedValue({
        shortMessage: "RPC call failed",
        cause: new Error("Unsupported method eth_getTransactionBySenderAndNonce"),
      }),
    });
    expect(await createFeeSplitSenderNonceLookup(wrappedRpc)(BUYER_ACCOUNT.address, 2))
      .toEqual({ status: "unsupported" });
  });

  it("fails closed on timeouts and other provider errors", async () => {
    const rpc = makeRpc({ request: vi.fn().mockRejectedValue(new Error("RPC request timed out")) });
    const result = await createFeeSplitSenderNonceLookup(rpc)(BUYER_ACCOUNT.address, 2);

    expect(result).toEqual({ status: "provider_error" });
    expect(rpc.getTransaction).not.toHaveBeenCalled();
  });

  it("resolves partial provider transaction objects by hash and rejects malformed or inconsistent responses", async () => {
    const rpc = makeRpc({
      request: vi.fn().mockResolvedValue({ hash: TX_HASH, from: BUYER_ACCOUNT.address, nonce: "0x2", to: SPLITTER, value: "0x0" }),
    });
    const resolved = await createFeeSplitSenderNonceLookup(rpc)(BUYER_ACCOUNT.address, 2);
    expect(resolved).toMatchObject({ status: "found", transaction: { hash: TX_HASH, input: "0x1234" } });
    expect(rpc.getTransaction).toHaveBeenCalledExactlyOnceWith({ hash: TX_HASH });

    const malformedRpc = makeRpc({ request: vi.fn().mockResolvedValue({ result: TX_HASH }) });
    expect(await createFeeSplitSenderNonceLookup(malformedRpc)(BUYER_ACCOUNT.address, 2))
      .toEqual({ status: "provider_error" });

    const inconsistentRpc = makeRpc({
      getTransaction: vi.fn().mockResolvedValue({ ...OBSERVED_TRANSACTION, hash: `0x${"b".repeat(64)}` }),
    });
    expect(await createFeeSplitSenderNonceLookup(inconsistentRpc)(BUYER_ACCOUNT.address, 2))
      .toEqual({ status: "provider_error" });

    const wrongChainRpc = makeRpc({
      getTransaction: vi.fn().mockResolvedValue({ ...OBSERVED_TRANSACTION, chainId: 1 }),
    });
    expect(await createFeeSplitSenderNonceLookup(wrongChainRpc)(BUYER_ACCOUNT.address, 2))
      .toEqual({ status: "provider_error" });
  });

  it("uses the provider chain ID only when the returned transaction omits one", async () => {
    const rpc = makeRpc({ getTransaction: vi.fn().mockResolvedValue({ ...OBSERVED_TRANSACTION, chainId: undefined }) });
    const result = await createFeeSplitSenderNonceLookup(rpc)(BUYER_ACCOUNT.address, 2);

    expect(result).toMatchObject({ status: "found", transaction: { chainId: 84532 } });
    expect(rpc.getChainId).toHaveBeenCalledOnce();
  });
});
