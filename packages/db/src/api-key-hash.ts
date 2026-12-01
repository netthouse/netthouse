import { createHash } from "node:crypto";

const STORED_HASH_PATTERN = /^[a-f0-9]{64}$/;

/** Hash a high-entropy API bearer token before database storage or lookup. */
export function hashApiKeyString(keyString: string): string {
  return createHash("sha256").update(keyString, "utf8").digest("hex");
}

/** Stored API-key hashes are lowercase SHA-256 hex digests. */
export function isStoredApiKeyHash(value: string): boolean {
  return STORED_HASH_PATTERN.test(value);
}

/** Return a stable fingerprint preview without exposing plaintext token fragments. */
export function getApiKeyPreview(storedValue: string): string {
  const fingerprint = isStoredApiKeyHash(storedValue)
    ? storedValue
    : hashApiKeyString(storedValue);

  return `${fingerprint.slice(0, 10)}...${fingerprint.slice(-6)}`;
}
