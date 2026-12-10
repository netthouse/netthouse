import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Hex } from "viem";
import { createSignedTransactionCipher } from "./signed-transaction-cipher.js";
import type { SignedTransactionCipher } from "./signed-transaction-cipher.js";

const VERSION_PREFIX = "v2:";
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const KEY_PATTERN = /^0x[a-f0-9]{64}$/i;
const RAW_TRANSACTION_PATTERN = /^0x(?:[a-f0-9]{2})+$/i;
const AAD_PREFIX = "netthouse-x402-signed-transaction:v2:";
const ACTIVE_KEY_ID_ENV = "X402_V2_SIGNED_TX_ACTIVE_KEY_ID";
const KEY_ENV_PREFIX = "X402_V2_SIGNED_TX_KEY_";
const LEGACY_KEY_ENV = "X402_V2_SIGNED_TX_LEGACY_V1_KEY";

export interface SignedTransactionKeyringConfig {
  /** New ciphertexts use this key ID. Keep old keys until all dependent outbox rows are terminal. */
  activeKeyId: string;
  /** Key values are supplied by the runtime secret provider; this module never reads the environment. */
  keys: Readonly<Record<string, Hex>>;
  /** Optional explicit bridge for decrypting legacy v1 envelopes during a controlled migration. */
  legacyV1Key?: Hex;
}

export type KeyringSignedTransactionCipher = SignedTransactionCipher;

function validateKeyId(value: string): void {
  if (!KEY_ID_PATTERN.test(value)) throw new TypeError("Invalid signed transaction encryption key ID");
}

function validateKey(value: string): Hex {
  if (!KEY_PATTERN.test(value) || /^0x0{64}$/i.test(value)) {
    throw new TypeError("Invalid signed transaction encryption key material");
  }
  return value as Hex;
}

function aadFor(keyId: string): Buffer {
  return Buffer.from(`${AAD_PREFIX}${keyId}`, "utf8");
}

/** Validate the persisted envelope format without decrypting or exposing signed bytes. */
export function isSupportedSignedTransactionCiphertextEnvelope(envelope: string): boolean {
  let encoded: string;
  if (envelope.startsWith("v1:")) {
    encoded = envelope.slice(3);
  } else if (envelope.startsWith(VERSION_PREFIX)) {
    const separator = envelope.indexOf(":", VERSION_PREFIX.length);
    if (separator < 0) return false;
    const keyId = envelope.slice(VERSION_PREFIX.length, separator);
    if (!KEY_ID_PATTERN.test(keyId)) return false;
    encoded = envelope.slice(separator + 1);
  } else {
    return false;
  }
  const packed = Buffer.from(encoded, "base64");
  return packed.length >= 29 && packed.toString("base64") === encoded;
}

export function createKeyringSignedTransactionCipher(
  config: SignedTransactionKeyringConfig,
): KeyringSignedTransactionCipher {
  const activeKeyId = config.activeKeyId;
  validateKeyId(activeKeyId);
  const keys = new Map<string, Hex>();
  for (const [keyId, rawKey] of Object.entries(config.keys)) {
    validateKeyId(keyId);
    keys.set(keyId, validateKey(rawKey));
  }

  const activeKey = keys.get(activeKeyId);
  if (!activeKey) throw new TypeError("Active signed transaction encryption key ID is not present in the keyring");
  const legacyCipher = config.legacyV1Key === undefined
    ? undefined
    : createSignedTransactionCipher(validateKey(config.legacyV1Key));

  return {
    encrypt(transaction) {
      if (!RAW_TRANSACTION_PATTERN.test(transaction)) {
        throw new TypeError("Signed transaction must be non-empty hex bytes");
      }
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", Buffer.from(activeKey.slice(2), "hex"), iv);
      cipher.setAAD(aadFor(activeKeyId));
      const ciphertext = Buffer.concat([
        cipher.update(Buffer.from(transaction.slice(2), "hex")),
        cipher.final(),
      ]);
      const tag = cipher.getAuthTag();
      const packed = Buffer.concat([iv, tag, ciphertext]).toString("base64");
      return `${VERSION_PREFIX}${activeKeyId}:${packed}`;
    },

    decrypt(envelope) {
      if (envelope.startsWith("v1:")) {
        if (!legacyCipher) throw new Error("Legacy signed transaction encryption key is not configured");
        return legacyCipher.decrypt(envelope);
      }
      if (!envelope.startsWith(VERSION_PREFIX)) throw new TypeError("Unsupported signed transaction ciphertext version");
      if (!isSupportedSignedTransactionCiphertextEnvelope(envelope)) {
        throw new TypeError("Invalid signed transaction ciphertext envelope");
      }

      const separator = envelope.indexOf(":", VERSION_PREFIX.length);
      if (separator < 0) throw new TypeError("Invalid signed transaction ciphertext envelope");
      const keyId = envelope.slice(VERSION_PREFIX.length, separator);
      const encoded = envelope.slice(separator + 1);
      if (!KEY_ID_PATTERN.test(keyId)) throw new TypeError("Invalid signed transaction ciphertext envelope");
      const key = keys.get(keyId);
      if (!key) throw new Error("Required signed transaction encryption key is unavailable");

      const packed = Buffer.from(encoded, "base64");
      if (packed.length < 29 || packed.toString("base64") !== encoded) {
        throw new TypeError("Invalid signed transaction ciphertext envelope");
      }
      const iv = packed.subarray(0, 12);
      const tag = packed.subarray(12, 28);
      const ciphertext = packed.subarray(28);
      try {
        const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key.slice(2), "hex"), iv);
        decipher.setAAD(aadFor(keyId));
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        const transaction = `0x${plaintext.toString("hex")}`;
        if (!RAW_TRANSACTION_PATTERN.test(transaction)) {
          throw new TypeError("Invalid decrypted signed transaction bytes");
        }
        return transaction as Hex;
      } catch {
        throw new Error("Could not authenticate or decrypt the signed transaction");
      }
    },
  };
}

/**
 * Build the keyring from secret-provider-injected environment variables. Never log this input.
 * The variable suffix is the key ID; set one key variable for every retained outbox key.
 */
export function createKeyringSignedTransactionCipherFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): KeyringSignedTransactionCipher {
  const activeKeyId = env[ACTIVE_KEY_ID_ENV]?.trim();
  if (!activeKeyId) throw new Error(`${ACTIVE_KEY_ID_ENV} is required`);

  const keys: Record<string, Hex> = Object.create(null) as Record<string, Hex>;
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(KEY_ENV_PREFIX)) continue;
    const keyId = name.slice(KEY_ENV_PREFIX.length);
    if (!value?.trim()) throw new Error("Signed transaction encryption keyring contains an empty key");
    keys[keyId] = value.trim() as Hex;
  }
  const legacyRaw = env[LEGACY_KEY_ENV];
  if (legacyRaw !== undefined && !legacyRaw.trim()) {
    throw new Error("Signed transaction legacy v1 encryption key is empty");
  }
  const legacyV1Key = legacyRaw?.trim();

  return createKeyringSignedTransactionCipher({
    activeKeyId,
    keys,
    ...(legacyV1Key ? { legacyV1Key: legacyV1Key as Hex } : {}),
  });
}
