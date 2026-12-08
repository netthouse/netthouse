import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import {
  createKeyringSignedTransactionCipher,
  createKeyringSignedTransactionCipherFromEnv,
} from "../src/x402/v2/signed-transaction-keyring.js";
import { createSignedTransactionCipher } from "../src/x402/v2/signed-transaction-cipher.js";

const KEY_OLD = `0x${"1".repeat(64)}` as Hex;
const KEY_NEW = `0x${"2".repeat(64)}` as Hex;
const RAW_TRANSACTION = "0x02f86c0180843b9aca0084773594008252089400000000000000000000000000000000000000018080c080a0" as Hex;

describe("signed transaction encryption keyring", () => {
  it("writes key-ID-bound v2 envelopes and decrypts them", () => {
    const config = {
      activeKeyId: "enc-2026-12-a",
      keys: { "enc-2026-12-a": KEY_OLD },
    };
    const cipher = createKeyringSignedTransactionCipher(config);
    config.activeKeyId = "enc-2026-12-b";
    const envelope = cipher.encrypt(RAW_TRANSACTION);

    expect(envelope.startsWith("v2:enc-2026-12-a:")).toBe(true);
    expect(envelope).not.toContain(RAW_TRANSACTION.slice(2));
    expect(cipher.decrypt(envelope)).toBe(RAW_TRANSACTION);
  });

  it("supports rotation by encrypting with the new active key while retaining old-key decryption", () => {
    const oldCipher = createKeyringSignedTransactionCipher({
      activeKeyId: "enc-2026-12-a",
      keys: { "enc-2026-12-a": KEY_OLD },
    });
    const oldEnvelope = oldCipher.encrypt(RAW_TRANSACTION);
    const rotatedCipher = createKeyringSignedTransactionCipher({
      activeKeyId: "enc-2026-12-b",
      keys: {
        "enc-2026-12-a": KEY_OLD,
        "enc-2026-12-b": KEY_NEW,
      },
    });
    const newEnvelope = rotatedCipher.encrypt(RAW_TRANSACTION);

    expect(newEnvelope.startsWith("v2:enc-2026-12-b:")).toBe(true);
    expect(rotatedCipher.decrypt(oldEnvelope)).toBe(RAW_TRANSACTION);
    expect(rotatedCipher.decrypt(newEnvelope)).toBe(RAW_TRANSACTION);
    expect(() => createKeyringSignedTransactionCipher({
      activeKeyId: "enc-2026-12-b",
      keys: { "enc-2026-12-b": KEY_NEW },
    }).decrypt(oldEnvelope)).toThrow("Required signed transaction encryption key is unavailable");
  });

  it("requires an explicit legacy key before decrypting v1 outbox envelopes", () => {
    const legacyEnvelope = createSignedTransactionCipher(KEY_OLD).encrypt(RAW_TRANSACTION);
    const withoutLegacy = createKeyringSignedTransactionCipher({
      activeKeyId: "enc-2026-12-b",
      keys: { "enc-2026-12-b": KEY_NEW },
    });
    const withLegacy = createKeyringSignedTransactionCipher({
      activeKeyId: "enc-2026-12-b",
      keys: { "enc-2026-12-b": KEY_NEW },
      legacyV1Key: KEY_OLD,
    });

    expect(() => withoutLegacy.decrypt(legacyEnvelope)).toThrow("Legacy signed transaction encryption key is not configured");
    expect(withLegacy.decrypt(legacyEnvelope)).toBe(RAW_TRANSACTION);
    expect(withLegacy.encrypt(RAW_TRANSACTION).startsWith("v2:enc-2026-12-b:")).toBe(true);
  });

  it("loads a keyring from the configured environment secret names", () => {
    const cipher = createKeyringSignedTransactionCipherFromEnv({
      X402_V2_SIGNED_TX_ACTIVE_KEY_ID: "enc-2026-12-a",
      "X402_V2_SIGNED_TX_KEY_enc-2026-12-a": KEY_NEW,
    });
    const envelope = cipher.encrypt(RAW_TRANSACTION);

    expect(envelope.startsWith("v2:enc-2026-12-a:")).toBe(true);
    expect(cipher.decrypt(envelope)).toBe(RAW_TRANSACTION);
  });

  it("fails closed on unknown IDs, missing active IDs, malformed keys and invalid IDs", () => {
    const cipher = createKeyringSignedTransactionCipher({
      activeKeyId: "enc-current",
      keys: { "enc-current": KEY_NEW },
    });
    const oldKeyCipher = createKeyringSignedTransactionCipher({
      activeKeyId: "enc-old",
      keys: { "enc-old": KEY_OLD },
    });
    const oldKeyEnvelope = oldKeyCipher.encrypt(RAW_TRANSACTION);
    expect(() => cipher.decrypt(oldKeyEnvelope)).toThrow("Required signed transaction encryption key is unavailable");
    expect(() => cipher.decrypt("v2:enc-old:AAAA")).toThrow("Invalid signed transaction ciphertext envelope");
    expect(() => createKeyringSignedTransactionCipher({
      activeKeyId: "../enc",
      keys: { "../enc": KEY_NEW },
    })).toThrow("Invalid signed transaction encryption key ID");
    expect(() => createKeyringSignedTransactionCipher({
      activeKeyId: "enc-zero",
      keys: { "enc-zero": `0x${"0".repeat(64)}` as Hex },
    })).toThrow("Invalid signed transaction encryption key material");
    expect(() => createKeyringSignedTransactionCipher({
      activeKeyId: "missing",
      keys: { other: KEY_NEW },
    })).toThrow("Active signed transaction encryption key ID is not present in the keyring");
    expect(() => createKeyringSignedTransactionCipherFromEnv({})).toThrow(
      "X402_V2_SIGNED_TX_ACTIVE_KEY_ID is required",
    );
    expect(() => createKeyringSignedTransactionCipherFromEnv({
      X402_V2_SIGNED_TX_ACTIVE_KEY_ID: "enc-current",
      X402_V2_SIGNED_TX_KEY_enc_current: "",
    })).toThrow("contains an empty key");
    expect(() => createKeyringSignedTransactionCipherFromEnv({
      X402_V2_SIGNED_TX_ACTIVE_KEY_ID: "enc-current",
      X402_V2_SIGNED_TX_KEY_enc_current: KEY_NEW,
      X402_V2_SIGNED_TX_LEGACY_V1_KEY: " ",
    })).toThrow("legacy v1 encryption key is empty");
  });
});
