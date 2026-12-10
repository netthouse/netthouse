import { describe, expect, it } from "vitest";
import { createSignedTransactionCipher, parseSignedTransactionEncryptionKey } from "../src/x402/v2/signed-transaction-cipher.js";
import type { Hex } from "viem";

const KEY = `0x${"1".repeat(64)}` as Hex;
const OTHER_KEY = `0x${"2".repeat(64)}` as Hex;
const RAW_TRANSACTION = "0x02f86c0180843b9aca0084773594008252089400000000000000000000000000000000000000018080c080a0" as Hex;

describe("local signed transaction cipher", () => {
  it("round-trips signed bytes through a versioned AES-256-GCM envelope", () => {
    const cipher = createSignedTransactionCipher(KEY);
    const envelope = cipher.encrypt(RAW_TRANSACTION);

    expect(envelope.startsWith("v1:")).toBe(true);
    expect(envelope).not.toContain(RAW_TRANSACTION.slice(2));
    expect(cipher.decrypt(envelope)).toBe(RAW_TRANSACTION);
    expect(cipher.encrypt(RAW_TRANSACTION)).not.toBe(envelope);
  });

  it("rejects authentication tampering and a different encryption key", () => {
    const envelope = createSignedTransactionCipher(KEY).encrypt(RAW_TRANSACTION);
    const encoded = envelope.slice(3);
    const packed = Buffer.from(encoded, "base64");
    packed[packed.length - 1] = (packed[packed.length - 1] ?? 0) ^ 1;
    const tampered = `v1:${packed.toString("base64")}`;

    expect(() => createSignedTransactionCipher(KEY).decrypt(tampered)).toThrow("Could not authenticate or decrypt");
    expect(() => createSignedTransactionCipher(OTHER_KEY).decrypt(envelope)).toThrow("Could not authenticate or decrypt");
  });

  it("rejects malformed envelopes, unsupported versions, and invalid raw bytes", () => {
    const cipher = createSignedTransactionCipher(KEY);
    expect(() => cipher.decrypt("v2:AAAA")).toThrow("Unsupported");
    expect(() => cipher.decrypt("v1:AAAA")).toThrow("Invalid signed transaction ciphertext envelope");
    expect(() => cipher.encrypt("0x123" as Hex)).toThrow("non-empty hex bytes");
    expect(() => createSignedTransactionCipher("0x1234" as Hex)).toThrow("32-byte hex");
  });

  it("parses only a 32-byte hex encryption key without exposing it in errors", () => {
    expect(parseSignedTransactionEncryptionKey(KEY)).toBe(KEY);
    expect(() => parseSignedTransactionEncryptionKey("not-a-key")).toThrow(
      "X402_V2_LOCAL_SIGNED_TX_ENCRYPTION_KEY must be a 32-byte hex key",
    );
  });
});
