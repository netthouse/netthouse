import { describe, expect, it, vi } from "vitest";
import { backfillApiKeyRows } from "../src/lib/api-key-backfill.js";

const hashKey = (value: string) => `sha256:${value}`;
const isHash = (value: string) => value.startsWith("sha256:");

const rows = [
  { id: "legacy-1", key: "nt_legacy-token-one" },
  { id: "hashed-1", key: "sha256:already-hashed" },
];

describe("API key legacy backfill", () => {
  it("reports legacy rows in dry-run mode without writing", async () => {
    const updateLegacyKey = vi.fn(async () => true);
    const getCurrentKey = vi.fn(async () => null);

    const result = await backfillApiKeyRows({
      rows,
      apply: false,
      isStoredApiKeyHash: isHash,
      hashApiKeyString: hashKey,
      updateLegacyKey,
      getCurrentKey,
    });

    expect(result).toEqual({
      totalRows: 2,
      alreadyHashedRows: 1,
      legacyRows: 1,
      migrated: 0,
      alreadyMigratedConcurrently: 0,
    });
    expect(updateLegacyKey).not.toHaveBeenCalled();
    expect(getCurrentKey).not.toHaveBeenCalled();
  });

  it("migrates only legacy values when apply is enabled", async () => {
    const updateLegacyKey = vi.fn(async () => true);
    const getCurrentKey = vi.fn(async () => null);

    const result = await backfillApiKeyRows({
      rows,
      apply: true,
      isStoredApiKeyHash: isHash,
      hashApiKeyString: hashKey,
      updateLegacyKey,
      getCurrentKey,
    });

    expect(result.migrated).toBe(1);
    expect(result.alreadyHashedRows).toBe(1);
    expect(updateLegacyKey).toHaveBeenCalledWith(rows[0], hashKey(rows[0]!.key));
    expect(getCurrentKey).not.toHaveBeenCalled();
  });

  it("counts a concurrently migrated row only after confirming the expected digest", async () => {
    const updateLegacyKey = vi.fn(async () => false);
    const getCurrentKey = vi.fn(async () => hashKey(rows[0]!.key));

    const result = await backfillApiKeyRows({
      rows: [rows[0]!],
      apply: true,
      isStoredApiKeyHash: isHash,
      hashApiKeyString: hashKey,
      updateLegacyKey,
      getCurrentKey,
    });

    expect(result.migrated).toBe(0);
    expect(result.alreadyMigratedConcurrently).toBe(1);
    expect(getCurrentKey).toHaveBeenCalledWith(rows[0]!.id);
  });

  it("fails closed when a legacy row changed to an unexpected value", async () => {
    const updateLegacyKey = vi.fn(async () => false);
    const getCurrentKey = vi.fn(async () => "a-different-value");

    await expect(
      backfillApiKeyRows({
        rows: [rows[0]!],
        apply: true,
        isStoredApiKeyHash: isHash,
        hashApiKeyString: hashKey,
        updateLegacyKey,
        getCurrentKey,
      }),
    ).rejects.toThrow("A key row changed unexpectedly; rerun the dry-run and inspect row counts");
  });

  it("does nothing when no legacy keys remain", async () => {
    const updateLegacyKey = vi.fn(async () => true);
    const getCurrentKey = vi.fn(async () => null);

    const result = await backfillApiKeyRows({
      rows: [rows[1]!],
      apply: true,
      isStoredApiKeyHash: isHash,
      hashApiKeyString: hashKey,
      updateLegacyKey,
      getCurrentKey,
    });

    expect(result.legacyRows).toBe(0);
    expect(result.migrated).toBe(0);
    expect(updateLegacyKey).not.toHaveBeenCalled();
  });
});
