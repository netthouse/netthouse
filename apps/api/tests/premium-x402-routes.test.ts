import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const { mockSelectResult, mockVerify, mockSettle, mockWriteEvent } = vi.hoisted(() => ({
  mockSelectResult: vi.fn(),
  mockVerify: vi.fn(),
  mockSettle: vi.fn(),
  mockWriteEvent: vi.fn(),
}));

vi.mock("@netthouse/db", () => ({
  db: {
    select: vi.fn(() => {
      type QueryChain = {
        from: (...args: unknown[]) => QueryChain;
        where: (...args: unknown[]) => QueryChain;
        limit: (...args: unknown[]) => Promise<unknown>;
      };
      const chain: QueryChain = {
        from: () => chain,
        where: () => chain,
        limit: () => mockSelectResult(),
      };
      return chain;
    }),
  },
  organizations: { id: {}, isSuspended: {} },
  x402PaymentEvents: {},
  x402Payments: {},
  subscriptions: { tier: {}, currentPeriodEnd: {} },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((column, value) => ({ column, value })),
  and: vi.fn((...conditions) => conditions),
  gte: vi.fn((column, value) => ({ column, value })),
}));

vi.mock("../src/facilitator/index.js", () => ({
  verify: mockVerify,
  settle: mockSettle,
}));

vi.mock("../src/lib/x402-events.js", () => ({
  claimX402Settlement: vi.fn().mockResolvedValue("claimed"),
  writeX402Event: mockWriteEvent,
}));

import premiumRoutes from "../src/routes/premium.js";

const EXPECTED_RESOURCES = [
  { resource: "/premium/data", amount: "100000" },
  { resource: "/market-data", amount: "50000" },
  { resource: "/agent-news", amount: "100000" },
  { resource: "/fx-rates", amount: "250000" },
] as const;

const TEST_SELLER = "0x34798CCeF50aaa45194E5E20008711A5Fbfd182C";
const TEST_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

describe("fixed x402 API resources", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSelectResult.mockResolvedValue([]);
  });

  it("issues Base Sepolia 402 challenges at the configured exact prices without settling", async () => {
    const app = Fastify();
    await app.register(premiumRoutes);

    try {
      for (const expected of EXPECTED_RESOURCES) {
        const response = await app.inject({ method: "GET", url: expected.resource });
        expect(response.statusCode).toBe(402);

        const body = response.json();
        expect(body.error).toBe("Payment required");
        expect(body.requirements).toMatchObject({
          scheme: "exact",
          network: "base-sepolia",
          payTo: TEST_SELLER,
          maxAmountRequired: expected.amount,
          resource: expected.resource,
          asset: TEST_USDC,
        });
        expect(response.headers["x-payment-requirements"]).toBeDefined();
      }

      expect(mockVerify).not.toHaveBeenCalled();
      expect(mockSettle).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
