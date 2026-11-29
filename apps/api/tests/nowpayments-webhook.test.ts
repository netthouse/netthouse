import { createHmac } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const PAYMENT_ID = "np-payment-4902542814";
const ORDER_ID = `netthouse:${ORG_A}:pro:33333333-3333-4333-8333-333333333333`;
const IPN_SECRET = "mock-only-ipn-secret";

const { state, mockSubscriptionReads } = vi.hoisted(() => ({
  state: {
    subscription: {} as Record<string, any>,
    updateCalls: [] as Array<{ values: Record<string, unknown>; condition: unknown }>,
    appliedUpdateCount: 0,
  },
  mockSubscriptionReads: vi.fn(),
}));

vi.mock("@netthouse/db", () => {
  const subscriptions = {
    id: { name: "id" },
    orgId: { name: "orgId" },
    providerPaymentId: { name: "providerPaymentId" },
    providerOrderId: { name: "providerOrderId" },
    tier: { name: "tier" },
    status: { name: "status" },
    amount: { name: "amount" },
    currentPeriodEnd: { name: "currentPeriodEnd" },
  };

  function matches(condition: any, row: Record<string, any>): boolean {
    if (!condition) return true;
    if (condition.kind === "eq") return row[condition.column.name] === condition.value;
    if (condition.kind === "and") return condition.conditions.every((part: any) => matches(part, row));
    if (condition.kind === "or") return condition.conditions.some((part: any) => matches(part, row));
    return false;
  }

  return {
    subscriptions,
    organizations: { id: { name: "id" } },
    db: {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn((condition: unknown) => ({
            limit: vi.fn(() => mockSubscriptionReads(condition)),
          })),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn((values: Record<string, unknown>) => ({
          where: vi.fn(async (condition: unknown) => {
            state.updateCalls.push({ values, condition });
            if (matches(condition, state.subscription)) {
              Object.assign(state.subscription, values);
              state.appliedUpdateCount += 1;
            }
          }),
        })),
      })),
    },
  };
});

vi.mock("drizzle-orm", () => ({
  and: vi.fn((...conditions) => ({ kind: "and", conditions })),
  eq: vi.fn((column, value) => ({ kind: "eq", column, value })),
  or: vi.fn((...conditions) => ({ kind: "or", conditions })),
}));

vi.mock("../src/lib/auth.js", () => ({
  requireOwnClerkOrg: vi.fn(),
}));

import billingRoutes from "../src/routes/billing.js";

const payload = {
  payment_id: PAYMENT_ID,
  order_id: ORDER_ID,
  payment_status: "finished",
  pay_currency: "usdcbase",
  price_amount: 29,
};

function signatureFor(value: Record<string, unknown>): string {
  const canonicalJson = JSON.stringify(value, Object.keys(value).sort());
  return createHmac("sha512", IPN_SECRET).update(canonicalJson).digest("hex");
}

async function createApp() {
  const app = Fastify();
  await app.register(billingRoutes);
  return app;
}

async function sendWebhook(app: FastifyInstance, body: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/webhooks/nowpayments",
    headers: { "x-nowpayments-sig": signatureFor(body) },
    payload: body,
  });
}

beforeEach(() => {
  vi.stubEnv("NOWPAYMENTS_IPN_SECRET", IPN_SECRET);
  state.subscription = {
    id: "44444444-4444-4444-8444-444444444444",
    orgId: ORG_A,
    tier: "free",
    provider: "nowpayments",
    providerPaymentId: PAYMENT_ID,
    providerOrderId: ORDER_ID,
    amount: "29",
    status: "pending",
    currentPeriodEnd: null,
  };
  state.updateCalls.length = 0;
  state.appliedUpdateCount = 0;
  mockSubscriptionReads.mockReset();
  mockSubscriptionReads.mockImplementation(async () => [{ ...state.subscription }]);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("NOWPayments webhook payment integrity", () => {
  it("rejects an IPN with an invalid signature before reading payment state", async () => {
    const app = await createApp();
    const response = await app.inject({
      method: "POST",
      url: "/webhooks/nowpayments",
      headers: { "x-nowpayments-sig": "invalid-signature" },
      payload,
    });

    expect(response.statusCode).toBe(401);
    expect(mockSubscriptionReads).not.toHaveBeenCalled();
    expect(state.appliedUpdateCount).toBe(0);
    await app.close();
  });

  it("rejects an order whose encoded organization differs from the stored subscription", async () => {
    const app = await createApp();
    const mismatchedPayload = {
      ...payload,
      order_id: `netthouse:${ORG_B}:pro:55555555-5555-4555-8555-555555555555`,
    };
    const response = await sendWebhook(app, mismatchedPayload);

    expect(response.statusCode).toBe(404);
    expect(state.appliedUpdateCount).toBe(0);
    expect(state.subscription.orgId).toBe(ORG_A);
    await app.close();
  });

  it("applies a finished IPN at most once, including concurrent and later replays", async () => {
    let arrived = 0;
    let releaseReads!: () => void;
    const bothReadsStarted = new Promise<void>((resolve) => {
      releaseReads = resolve;
    });
    mockSubscriptionReads.mockImplementation(async () => {
      const snapshot = { ...state.subscription };
      arrived += 1;
      if (arrived === 2) releaseReads();
      await bothReadsStarted;
      return [snapshot];
    });

    const app = await createApp();
    const [first, concurrentReplay] = await Promise.all([
      sendWebhook(app, payload),
      sendWebhook(app, payload),
    ]);

    expect(first.statusCode).toBe(200);
    expect(concurrentReplay.statusCode).toBe(200);
    expect(state.appliedUpdateCount).toBe(1);
    expect(state.subscription.status).toBe("active");
    expect(state.subscription.tier).toBe("pro");
    const periodEndAfterFirstActivation = state.subscription.currentPeriodEnd;

    const laterReplay = await sendWebhook(app, payload);
    expect(laterReplay.statusCode).toBe(200);
    expect(state.appliedUpdateCount).toBe(1);
    expect(state.subscription.currentPeriodEnd).toEqual(periodEndAfterFirstActivation);
    await app.close();
  });

  it("does not activate the subscription when payment amount or currency differs", async () => {
    const app = await createApp();
    const response = await sendWebhook(app, {
      ...payload,
      price_amount: 28,
    });

    expect(response.statusCode).toBe(400);
    expect(state.appliedUpdateCount).toBe(0);
    expect(state.subscription.status).toBe("pending");
    await app.close();
  });
});
