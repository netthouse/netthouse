import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

const {
  mockAgentRows,
  mockInsertedRows,
  mockInsertValues,
  mockSelectConditions,
  mockValidateApiKey,
  mockHasScope,
} = vi.hoisted(() => ({
  mockAgentRows: [] as Array<Record<string, any>>,
  mockInsertedRows: [] as Array<Record<string, any>>,
  mockInsertValues: vi.fn(),
  mockSelectConditions: [] as unknown[],
  mockValidateApiKey: vi.fn(),
  mockHasScope: vi.fn(),
}));

vi.mock("@netthouse/db", () => {
  const agents = { id: { name: "id" }, orgId: { name: "orgId" } };

  function matches(condition: any, row: Record<string, any>): boolean {
    if (!condition) return true;
    if (condition.kind === "eq") return row[condition.column.name] === condition.value;
    if (condition.kind === "and") return condition.conditions.every((part: any) => matches(part, row));
    return true;
  }

  return {
    agents,
    validateApiKey: mockValidateApiKey,
    hasScope: mockHasScope,
    db: {
      select: vi.fn(() => {
        let condition: any;
        const query: any = {
          from: vi.fn(() => query),
          where: vi.fn((nextCondition: unknown) => {
            condition = nextCondition;
            mockSelectConditions.push(nextCondition);
            return query;
          }),
          then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
            const rows = mockAgentRows.filter((row) => matches(condition, row));
            return Promise.resolve(rows).then(resolve, reject);
          },
        };
        return query;
      }),
      insert: vi.fn(() => ({
        values: vi.fn((values: Record<string, unknown>) => {
          mockInsertValues(values);
          return {
            returning: vi.fn(async () => {
              const row = { id: "33333333-3333-4333-8333-333333333333", ...values };
              mockAgentRows.push(row);
              mockInsertedRows.push(row);
              return [row];
            }),
          };
        }),
      })),
    },
  };
});

vi.mock("drizzle-orm", () => ({
  and: vi.fn((...conditions) => ({ kind: "and", conditions })),
  eq: vi.fn((column, value) => ({ kind: "eq", column, value })),
}));

import agentRoutes from "../src/routes/agents.js";

async function createApp() {
  const app = Fastify();
  await app.register(agentRoutes);
  return app;
}

describe("agent routes authorization and tenant isolation", () => {
  beforeEach(() => {
    mockAgentRows.length = 0;
    mockInsertedRows.length = 0;
    mockSelectConditions.length = 0;
    mockInsertValues.mockClear();
    mockValidateApiKey.mockReset();
    mockHasScope.mockReset();

    mockAgentRows.push(
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        orgId: ORG_A,
        name: "org-a-agent",
        status: "active",
      },
      {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        orgId: ORG_B,
        name: "org-b-agent",
        status: "active",
      }
    );

    const keys: Record<string, { id: string; orgId: string; name: string; scopes: string[] }> = {
      "org-a-read": { id: "key-a-read", orgId: ORG_A, name: "A read", scopes: ["read"] },
      "org-a-write": { id: "key-a-write", orgId: ORG_A, name: "A write", scopes: ["read", "write"] },
      "org-a-admin": { id: "key-a-admin", orgId: ORG_A, name: "A admin", scopes: ["admin"] },
    };
    mockValidateApiKey.mockImplementation(async (token: string) => keys[token] ?? null);
    mockHasScope.mockImplementation((apiKey: { scopes: string[] }, required: string) =>
      apiKey.scopes.includes("admin") || apiKey.scopes.includes(required)
    );
  });

  it("rejects requests without a Bearer API key", async () => {
    const app = await createApp();
    const response = await app.inject({ method: "GET", url: "/agents" });

    expect(response.statusCode).toBe(401);
    expect(mockSelectConditions).toHaveLength(0);
    await app.close();
  });

  it("returns only agents belonging to the API key organization", async () => {
    const app = await createApp();
    const response = await app.inject({
      method: "GET",
      url: "/agents",
      headers: { authorization: "Bearer org-a-read" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().agents.map((agent: { name: string }) => agent.name)).toEqual(["org-a-agent"]);
    expect(mockHasScope).toHaveBeenCalledWith(expect.objectContaining({ orgId: ORG_A }), "read");
    await app.close();
  });

  it("does not reveal another organization's agent by ID", async () => {
    const app = await createApp();
    const response = await app.inject({
      method: "GET",
      url: "/agents/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      headers: { authorization: "Bearer org-a-read" },
    });

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("rejects creation for a different organization without inserting", async () => {
    const app = await createApp();
    const response = await app.inject({
      method: "POST",
      url: "/agents",
      headers: { authorization: "Bearer org-a-write" },
      payload: { orgId: ORG_B, name: "cross-tenant", status: "active" },
    });

    expect(response.statusCode).toBe(403);
    expect(mockInsertValues).not.toHaveBeenCalled();
    await app.close();
  });

  it("requires write scope to create an agent in the key's own organization", async () => {
    const app = await createApp();
    const response = await app.inject({
      method: "POST",
      url: "/agents",
      headers: { authorization: "Bearer org-a-read" },
      payload: { orgId: ORG_A, name: "read-key-cannot-write" },
    });

    expect(response.statusCode).toBe(403);
    expect(mockInsertValues).not.toHaveBeenCalled();
    await app.close();
  });

  it("allows a scoped write key only within its own organization", async () => {
    const app = await createApp();
    const response = await app.inject({
      method: "POST",
      url: "/agents",
      headers: { authorization: "Bearer org-a-write" },
      payload: { orgId: ORG_A, name: "new-org-a-agent" },
    });

    expect(response.statusCode).toBe(201);
    expect(mockInsertedRows).toHaveLength(1);
    expect(mockInsertedRows[0]).toMatchObject({ orgId: ORG_A, name: "new-org-a-agent" });
    await app.close();
  });

  it("does not let an admin-scoped key cross its organization boundary", async () => {
    const app = await createApp();
    const response = await app.inject({
      method: "POST",
      url: "/agents",
      headers: { authorization: "Bearer org-a-admin" },
      payload: { orgId: ORG_B, name: "admin-cross-tenant" },
    });

    expect(response.statusCode).toBe(403);
    expect(mockInsertValues).not.toHaveBeenCalled();
    await app.close();
  });
});
