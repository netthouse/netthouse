import { describe, expect, it } from "vitest";
import {
  getApiKeyPreview,
  hashApiKeyString,
  isStoredApiKeyHash,
} from "../../../packages/db/src/api-key-hash.js";

describe("API key storage fingerprints", () => {
  const legacyToken = `nt_${"a1".repeat(32)}`;

  it("produces a stable 64-character SHA-256 digest for the bearer token", () => {
    const digest = hashApiKeyString(legacyToken);

    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(hashApiKeyString(legacyToken)).toBe(digest);
    expect(digest).not.toContain(legacyToken);
    expect(isStoredApiKeyHash(digest)).toBe(true);
  });

  it("shows the same fingerprint for legacy plaintext and migrated hash without token fragments", () => {
    const digest = hashApiKeyString(legacyToken);
    const previewFromLegacy = getApiKeyPreview(legacyToken);
    const previewFromHash = getApiKeyPreview(digest);

    expect(previewFromLegacy).toBe(previewFromHash);
    expect(previewFromLegacy).not.toContain("nt_");
    expect(previewFromLegacy).not.toContain(legacyToken.slice(-6));
  });

  it("does not mistake a normal generated token for an already stored hash", () => {
    expect(isStoredApiKeyHash(legacyToken)).toBe(false);
  });
});
