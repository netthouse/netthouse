import { describe, it, expect, vi, beforeEach } from "vitest";
import Fastify from "fastify";

const { mockQueryResult } = vi.hoisted(() => ({
  mockQueryResult: vi.fn(),
}));

// This route test must stay isolated: no Postgres connection is needed.
vi.mock("@netthouse/db", () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => mockQueryResult()),
      })),
    })),
  },
  organizations: { id: {}, isSuspended: {} },
  x402PaymentEvents: {},
  x402Payments: {},
  subscriptions: {},
}));

// The route only needs to construct this expression; the mock DB ignores it.
vi.mock("drizzle-orm", () => ({
  eq: vi.fn((column, value) => ({ column, value })),
  and: vi.fn((...conditions) => conditions),
  gte: vi.fn((column, value) => ({ column, value })),
}));

import discoverRoutes from "../src/routes/discover.js";

const CATALOG_ORG_ID = "95f60a9c-6f41-48b2-87fe-b13f9ee61871";

async function getDiscover() {
  const app = Fastify();
  await app.register(discoverRoutes);
  return app.inject({ method: "GET", url: "/discover" });
}

describe("GET /discover", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQueryResult.mockResolvedValue([]);
  });

  it("returns catalog with x402 spec structure", async () => {
    const res = await getDiscover();
    expect(res.statusCode).toBe(200);

    const body = JSON.parse(res.payload) as {
      x402Version: number;
      items: Array<{
        resource: string;
        type: string;
        x402Version: number;
        accepts: Array<{
          scheme: string;
          network: string;
          payTo: string;
          maxAmountRequired: string;
          asset: string;
        }>;
        lastUpdated: string;
      }>;
      pagination: { limit: number; offset: number; total: number };
    };

    expect(body.x402Version).toBe(1);
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.items.length).toBeGreaterThan(0);
    expect(
      body.items.map(({ resource, accepts }) => ({
        resource,
        amount: accepts[0]?.maxAmountRequired,
      }))
    ).toEqual([
      { resource: "/premium/data", amount: "100000" },
      { resource: "/market-data", amount: "50000" },
      { resource: "/agent-news", amount: "100000" },
      { resource: "/fx-rates", amount: "250000" },
    ]);
    expect(body.pagination).toMatchObject({
      offset: 0,
      total: body.items.length,
    });

    const first = body.items[0];
    expect(first.resource).toBe("/premium/data");
    expect(first.type).toBe("http");
    expect(first.x402Version).toBe(1);
    expect(first.lastUpdated).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const req = first.accepts[0];
    expect(first.accepts).toHaveLength(1);
    expect(req.scheme).toBe("exact");
    expect(req.network).toBe("base-sepolia");
    expect(req.payTo).toMatch(/^0x[a-fA-F0-9]{40}$/);
    expect(req.maxAmountRequired).toBe("100000");
    expect(req.asset).toMatch(/^0x[a-fA-F0-9]{40}$/);
  });

  it("includes the Base Sepolia USDC asset address", async () => {
    const res = await getDiscover();
    const { items } = JSON.parse(res.payload);
    const asset = items[0].accepts[0].asset;

    expect(asset.toLowerCase()).toBe(
      "0x036CbD53842c5426634e7929541eC2318f3dCF7e".toLowerCase()
    );
  });

  it("returns 503 instead of advertising resources on Base mainnet", async () => {
    vi.stubEnv("X402_NETWORK", "base");

    try {
      const res = await getDiscover();
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.payload).code).toBe(
        "X402_MAINNET_SETTLEMENT_DISABLED"
      );
      expect(mockQueryResult).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("omits resources owned by a suspended organization", async () => {
    mockQueryResult.mockResolvedValue([{ id: CATALOG_ORG_ID }]);

    const res = await getDiscover();
    const body = JSON.parse(res.payload);

    expect(res.statusCode).toBe(200);
    expect(body.items).toHaveLength(0);
    expect(body.pagination).toMatchObject({ limit: 0, offset: 0, total: 0 });
  });
});
