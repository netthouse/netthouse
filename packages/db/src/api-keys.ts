import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "./index.js";
import { apiKeys } from "./schema.js";
import {
  getApiKeyPreview,
  hashApiKeyString,
} from "./api-key-hash.js";

export { getApiKeyPreview, hashApiKeyString, isStoredApiKeyHash } from "./api-key-hash.js";

export type ApiKeyScope = "read" | "write" | "transact" | "admin";

export function generateKeyString(): string {
  return "nt_" + randomBytes(32).toString("hex");
}

export async function createApiKey(input: {
  orgId: string;
  name: string;
  scopes: ApiKeyScope[];
}) {
  const token = generateKeyString();
  const [created] = await db
    .insert(apiKeys)
    .values({
      orgId: input.orgId,
      name: input.name,
      key: hashApiKeyString(token),
      scopes: input.scopes,
    })
    .returning();

  if (!created) {
    throw new Error("Failed to create API key");
  }

  // Return the bearer token once, but never return its stored digest.
  return {
    id: created.id,
    orgId: created.orgId,
    name: created.name,
    scopes: created.scopes,
    isActive: created.isActive,
    createdAt: created.createdAt,
    lastUsedAt: created.lastUsedAt,
    key: token,
  };
}

export async function validateApiKey(keyString: string) {
  if (!keyString || keyString.length > 512) return null;

  const keyHash = hashApiKeyString(keyString);
  let [found] = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.key, keyHash));

  // Transitional compatibility: old keys were stored verbatim. If one is
  // presented before the backfill runs, migrate that row during validation.
  if (!found) {
    [found] = await db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.key, keyString));
  }

  if (!found || !found.isActive) return null;

  const [updated] = await db
    .update(apiKeys)
    .set({ key: keyHash, lastUsedAt: new Date() })
    .where(
      and(
        eq(apiKeys.id, found.id),
        eq(apiKeys.key, found.key),
        eq(apiKeys.isActive, true),
      ),
    )
    .returning();

  let activeRow = updated;
  if (!activeRow) {
    // Another request may have migrated the legacy value first. Re-read only
    // the expected digest and active state; a concurrently revoked key fails.
    [activeRow] = await db
      .select()
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.id, found.id),
          eq(apiKeys.key, keyHash),
          eq(apiKeys.isActive, true),
        ),
      );
  }

  if (!activeRow) return null;

  return {
    id: activeRow.id,
    orgId: activeRow.orgId,
    name: activeRow.name,
    scopes: activeRow.scopes,
    isActive: activeRow.isActive,
    createdAt: activeRow.createdAt,
    lastUsedAt: activeRow.lastUsedAt,
  };
}

export function hasScope(apiKey: { scopes: unknown }, required: ApiKeyScope): boolean {
  const scopes = Array.isArray(apiKey.scopes) ? apiKey.scopes : [];
  if (scopes.includes("admin")) return true;
  return scopes.includes(required);
}

export async function listApiKeys(orgId: string) {
  const rows = await db.select().from(apiKeys).where(eq(apiKeys.orgId, orgId));
  return rows.map(({ key, ...rest }) => ({
    ...rest,
    keyPreview: getApiKeyPreview(key),
  }));
}

export async function revokeApiKey(id: string) {
  const [updated] = await db
    .update(apiKeys)
    .set({ isActive: false })
    .where(eq(apiKeys.id, id))
    .returning();

  if (!updated) return undefined;

  return {
    id: updated.id,
    orgId: updated.orgId,
    name: updated.name,
    scopes: updated.scopes,
    isActive: updated.isActive,
    createdAt: updated.createdAt,
    lastUsedAt: updated.lastUsedAt,
  };
}
