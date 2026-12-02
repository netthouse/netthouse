export type ApiKeyBackfillRow = {
  id: string;
  key: string;
};

export type ApiKeyBackfillResult = {
  totalRows: number;
  alreadyHashedRows: number;
  legacyRows: number;
  migrated: number;
  alreadyMigratedConcurrently: number;
};

type ApiKeyBackfillOptions = {
  rows: readonly ApiKeyBackfillRow[];
  apply: boolean;
  isStoredApiKeyHash: (value: string) => boolean;
  hashApiKeyString: (value: string) => string;
  updateLegacyKey: (row: ApiKeyBackfillRow, digest: string) => Promise<boolean>;
  getCurrentKey: (id: string) => Promise<string | null>;
};

export async function backfillApiKeyRows({
  rows,
  apply,
  isStoredApiKeyHash,
  hashApiKeyString,
  updateLegacyKey,
  getCurrentKey,
}: ApiKeyBackfillOptions): Promise<ApiKeyBackfillResult> {
  const legacyRows = rows.filter((row) => !isStoredApiKeyHash(row.key));
  const result: ApiKeyBackfillResult = {
    totalRows: rows.length,
    alreadyHashedRows: rows.length - legacyRows.length,
    legacyRows: legacyRows.length,
    migrated: 0,
    alreadyMigratedConcurrently: 0,
  };

  if (!apply || legacyRows.length === 0) return result;

  for (const row of legacyRows) {
    const digest = hashApiKeyString(row.key);
    const updated = await updateLegacyKey(row, digest);

    if (updated) {
      result.migrated += 1;
      continue;
    }

    const currentKey = await getCurrentKey(row.id);
    if (currentKey === digest) {
      result.alreadyMigratedConcurrently += 1;
      continue;
    }

    throw new Error("A key row changed unexpectedly; rerun the dry-run and inspect row counts");
  }

  return result;
}
