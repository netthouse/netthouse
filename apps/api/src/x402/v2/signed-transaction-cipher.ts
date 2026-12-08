import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Hex } from "viem";

const CIPHER_PREFIX = "v1:";
const AAD = Buffer.from("netthouse-x402-signed-transaction:v1", "utf8");
const RAW_TRANSACTION = /^0x(?:[a-f0-9]{2})+$/i;

export interface SignedTransactionCipher {
  encrypt(transaction: Hex): string;
  decrypt(envelope: string): Hex;
}

export function parseSignedTransactionEncryptionKey(value: string): Hex {
  if (!/^0x[a-f0-9]{64}$/i.test(value)) {
    throw new TypeError("X402_V2_LOCAL_SIGNED_TX_ENCRYPTION_KEY must be a 32-byte hex key");
  }
  return value as Hex;
}

export function createSignedTransactionCipher(key: Hex): SignedTransactionCipher {
  if (!/^0x[a-f0-9]{64}$/i.test(key)) throw new TypeError("Signed transaction encryption key must be 32-byte hex");
  const keyBytes = Buffer.from(key.slice(2), "hex");

  return {
    encrypt(transaction) {
      if (!RAW_TRANSACTION.test(transaction)) throw new TypeError("Signed transaction must be non-empty hex bytes");
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", keyBytes, iv);
      cipher.setAAD(AAD);
      const ciphertext = Buffer.concat([
        cipher.update(Buffer.from(transaction.slice(2), "hex")),
        cipher.final(),
      ]);
      const tag = cipher.getAuthTag();
      return `${CIPHER_PREFIX}${Buffer.concat([iv, tag, ciphertext]).toString("base64")}`;
    },

    decrypt(envelope) {
      if (!envelope.startsWith(CIPHER_PREFIX)) throw new TypeError("Unsupported signed transaction ciphertext version");
      const encoded = envelope.slice(CIPHER_PREFIX.length);
      const packed = Buffer.from(encoded, "base64");
      if (packed.length < 29 || packed.toString("base64") !== encoded) {
        throw new TypeError("Invalid signed transaction ciphertext envelope");
      }
      const iv = packed.subarray(0, 12);
      const tag = packed.subarray(12, 28);
      const ciphertext = packed.subarray(28);
      try {
        const decipher = createDecipheriv("aes-256-gcm", keyBytes, iv);
        decipher.setAAD(AAD);
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        const transaction = `0x${plaintext.toString("hex")}`;
        if (!RAW_TRANSACTION.test(transaction)) throw new TypeError("Invalid decrypted signed transaction bytes");
        return transaction as Hex;
      } catch {
        throw new Error("Could not authenticate or decrypt the signed transaction");
      }
    },
  };
}
