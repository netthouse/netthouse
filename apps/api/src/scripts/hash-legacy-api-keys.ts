import "dotenv/config";
import { and, eq } from "drizzle-orm";
import { backfillApiKeyRows } from "../lib/api-key-backfill.js";

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL must be set; refusing the local fallback connection");
  }

  const args = process.argv.slice(2);
  if (args.some((argument) => argument !== "--apply")) {
    throw new Error("Usage: tsx src/scripts/hash-legacy-api-keys.ts [--apply]");
  }

  const apply = args.includes("--apply");
  const { apiKeys, client, db, hashApiKeyString, isStoredApiKeyHash } =
    await import("@netthouse/db");

  try {
    const rows = await db
      .select({ id: apiKeys.id, key: apiKeys.key })
      .from(apiKeys);
    const result = await backfillApiKeyRows({
      rows,
      apply,
      hashApiKeyString,
      isStoredApiKeyHash,
      updateLegacyKey: async (row, digest) => {
        const [updated] = await db
          .update(apiKeys)
          .set({ key: digest })
          .where(and(eq(apiKeys.id, row.id), eq(apiKeys.key, row.key)))
          .returning({ id: apiKeys.id });
        return Boolean(updated);
      },
      getCurrentKey: async (id) => {
        const [current] = await db
          .select({ key: apiKeys.key })
          .from(apiKeys)
          .where(eq(apiKeys.id, id));
        return current?.key ?? null;
      },
    });

    console.log(
      `API key rows: ${result.totalRows}; already hashed: ${result.alreadyHashedRows}; legacy plaintext: ${result.legacyRows}; mode: ${apply ? "apply" : "dry-run"}`,
    );

    if (!apply || result.legacyRows === 0) {
      if (!apply && result.legacyRows > 0) {
        console.log("Dry run only. Re-run with --apply to migrate these rows.");
      }
      return;
    }

    console.log(
      `Backfill complete. Migrated: ${result.migrated}; concurrently migrated: ${result.alreadyMigratedConcurrently}. No token values were printed.`,
    );
  } finally {
    await client.end();
  }
}

main().catch(() => {
  console.error(
    "API-key hash backfill failed. No key values or connection details were printed; inspect the database safely and retry.",
  );
  process.exitCode = 1;
});
