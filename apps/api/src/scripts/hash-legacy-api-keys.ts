import "dotenv/config";
import { and, eq } from "drizzle-orm";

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
    const legacyRows = rows.filter((row) => !isStoredApiKeyHash(row.key));

    console.log(
      `API key rows: ${rows.length}; already hashed: ${rows.length - legacyRows.length}; legacy plaintext: ${legacyRows.length}; mode: ${apply ? "apply" : "dry-run"}`,
    );

    if (!apply || legacyRows.length === 0) {
      if (!apply && legacyRows.length > 0) {
        console.log("Dry run only. Re-run with --apply to migrate these rows.");
      }
      return;
    }

    let migrated = 0;
    let alreadyMigratedConcurrently = 0;

    for (const row of legacyRows) {
      const digest = hashApiKeyString(row.key);
      const [updated] = await db
        .update(apiKeys)
        .set({ key: digest })
        .where(and(eq(apiKeys.id, row.id), eq(apiKeys.key, row.key)))
        .returning({ id: apiKeys.id });

      if (updated) {
        migrated += 1;
        continue;
      }

      const [current] = await db
        .select({ key: apiKeys.key })
        .from(apiKeys)
        .where(eq(apiKeys.id, row.id));

      if (current?.key === digest) {
        alreadyMigratedConcurrently += 1;
        continue;
      }

      throw new Error("A key row changed unexpectedly; rerun the dry-run and inspect row counts");
    }

    console.log(
      `Backfill complete. Migrated: ${migrated}; concurrently migrated: ${alreadyMigratedConcurrently}. No token values were printed.`,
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
