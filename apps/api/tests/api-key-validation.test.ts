import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockSelectResults,
  mockUpdateResults,
  mockSelectConditions,
  mockUpdateValues,
  mockUpdateConditions,
  mockDb,
} = vi.hoisted(() => {
  const selectResults: unknown[][] = [];
  const updateResults: unknown[][] = [];
  const selectConditions: unknown[] = [];
  const updateValues: unknown[] = [];
  const updateConditions: unknown[] = [];

  const db = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn((condition: unknown) => {
          selectConditions.push(condition);
          return Promise.resolve(selectResults.shift() ?? []);
        }),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn((values: unknown) => {
        updateValues.push(values);
        return {
          where: vi.fn((condition: unknown) => {
            updateConditions.push(condition);
            return {
              returning: vi.fn(async () => updateResults.shift() ?? []),
            };
          }),
        };
      }),
    })),
  };

  return {
    mockSelectResults: selectResults,
    mockUpdateResults: updateResults,
    mockSelectConditions: selectConditions,
    mockUpdateValues: updateValues,
    mockUpdateConditions: updateConditions,
    mockDb: db,
  };
});

vi.mock("../../../packages/db/src/index.js", () => ({ db: mockDb }));

import {
  hasScope,
  validateApiKey,
} from "../../../packages/db/src/api-keys.js";
import { hashApiKeyString } from "../../../packages/db/src/api-key-hash.js";

type ApiKeyRow = {
  id: string;
  orgId: string;
  name: string;
  key: string;
  scopes: string[];
  isActive: boolean;
  createdAt: Date;
  lastUsedAt: Date | null;
};

const token = `nt_${"a1".repeat(32)}`;
const keyHash = hashApiKeyString(token);
const createdAt = new Date("2026-12-01T12:00:00.000Z");

function makeRow(overrides: Partial<ApiKeyRow> = {}): ApiKeyRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    orgId: "22222222-2222-4222-8222-222222222222",
    name: "read-only test key",
    key: keyHash,
    scopes: ["read"],
    isActive: true,
    createdAt,
    lastUsedAt: null,
    ...overrides,
  };
}

describe("API key scopes and validation", () => {
  beforeEach(() => {
    mockSelectResults.length = 0;
    mockUpdateResults.length = 0;
    mockSelectConditions.length = 0;
    mockUpdateValues.length = 0;
    mockUpdateConditions.length = 0;
    vi.clearAllMocks();
  });

  it("grants only the requested scope unless admin is present", () => {
    expect(hasScope({ scopes: ["read"] }, "read")).toBe(true);
    expect(hasScope({ scopes: ["read"] }, "write")).toBe(false);
    expect(hasScope({ scopes: ["admin"] }, "transact")).toBe(true);
  });

  it("fails closed when scope data is malformed", () => {
    expect(hasScope({ scopes: "admin" }, "read")).toBe(false);
    expect(hasScope({ scopes: null }, "write")).toBe(false);
    expect(hasScope({}, "transact")).toBe(false);
  });

  it("validates a hashed key, updates last-used time, and never returns the stored hash", async () => {
    const row = makeRow();
    mockSelectResults.push([row]);
    mockUpdateResults.push([{ ...row, lastUsedAt: new Date() }]);

    const result = await validateApiKey(token);

    expect(result).toMatchObject({
      id: row.id,
      orgId: row.orgId,
      name: row.name,
      scopes: ["read"],
      isActive: true,
    });
    expect(result).not.toHaveProperty("key");
    expect(mockSelectConditions).toHaveLength(1);
    expect(mockUpdateValues[0]).toEqual({
      key: keyHash,
      lastUsedAt: expect.any(Date),
    });
    expect(mockUpdateConditions).toHaveLength(1);
  });

  it("falls back to a legacy plaintext row and migrates it to its digest", async () => {
    const legacyRow = makeRow({ key: token });
    mockSelectResults.push([], [legacyRow]);
    mockUpdateResults.push([{ ...legacyRow, key: keyHash }]);

    const result = await validateApiKey(token);

    expect(result).toMatchObject({ id: legacyRow.id, isActive: true });
    expect(result).not.toHaveProperty("key");
    expect(mockSelectConditions).toHaveLength(2);
    expect(mockUpdateValues[0]).toEqual({
      key: keyHash,
      lastUsedAt: expect.any(Date),
    });
  });

  it("rejects missing and inactive keys without updating the database", async () => {
    mockSelectResults.push([], []);
    await expect(validateApiKey(token)).resolves.toBeNull();
    expect(mockUpdateValues).toHaveLength(0);

    mockSelectResults.push([makeRow({ isActive: false })]);
    await expect(validateApiKey(token)).resolves.toBeNull();
    expect(mockUpdateValues).toHaveLength(0);
  });

  it("rejects oversized input before querying the database", async () => {
    await expect(validateApiKey("x".repeat(513))).resolves.toBeNull();
    expect(mockSelectConditions).toHaveLength(0);
  });

  it("fails closed if a concurrently revoked key cannot be re-read as active", async () => {
    mockSelectResults.push([makeRow()], []);
    mockUpdateResults.push([]);

    await expect(validateApiKey(token)).resolves.toBeNull();
    expect(mockSelectConditions).toHaveLength(2);
  });

  it("accepts a concurrently migrated key only after re-reading the active digest", async () => {
    const row = makeRow({ key: token });
    mockSelectResults.push([], [row], [makeRow()]);
    mockUpdateResults.push([]);

    const result = await validateApiKey(token);

    expect(result).toMatchObject({ id: row.id, isActive: true });
    expect(result).not.toHaveProperty("key");
    expect(mockSelectConditions).toHaveLength(3);
  });
});
