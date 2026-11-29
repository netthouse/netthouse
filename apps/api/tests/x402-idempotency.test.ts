import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const PAYER = "0x1111111111111111111111111111111111111111";
const SELLER = "0x2222222222222222222222222222222222222222";
const FAKE_TX_HASH = `0x${"a".repeat(64)}`;

const {
  state,
  mockDecodePayment,
  mockVerify,
  mockSettle,
} = vi.hoisted(() => ({
  state: {
    events: [] as Array<Record<string, any>>,
    payments: [] as Array<Record<string, any>>,
    fingerprints: new Set<string>(),
    failClaim: false,
  },
  mockDecodePayment: vi.fn(),
  mockVerify: vi.fn(),
  mockSettle: vi.fn(),
}));

vi.mock("@netthouse/db", () => {
  const organizations = { id: { name: "id" }, isSuspended: { name: "isSuspended" } };
  const subscriptions = { orgId: { name: "orgId" }, tier: { name: "tier" } };
  const x402PaymentEvents = {
    id: { name: "id" },
    orgId: { name: "orgId" },
    paymentId: { name: "paymentId" },
    attemptId: { name: "attemptId" },
    requestId: { name: "requestId" },
    eventType: { name: "eventType" },
    severity: { name: "severity" },
    network: { name: "network" },
    resource: { name: "resource" },
    httpMethod: { name: "httpMethod" },
    amountRaw: { name: "amountRaw" },
    payerAddress: { name: "payerAddress" },
    payToAddress: { name: "payToAddress" },
    txHash: { name: "txHash" },
    httpStatus: { name: "httpStatus" },
    safeErrorCode: { name: "safeErrorCode" },
    metadata: { name: "metadata" },
    createdAt: { name: "createdAt" },
    paymentFingerprint: { name: "paymentFingerprint" },
  };
  const x402Payments = { id: { name: "id" }, txHash: { name: "txHash" } };

  return {
    organizations,
    subscriptions,
    x402PaymentEvents,
    x402Payments,
    db: {
      select: vi.fn(() => {
        let table: unknown;
        const query: any = {
          from: vi.fn((nextTable: unknown) => {
            table = nextTable;
            return query;
          }),
          where: vi.fn(() => query),
          limit: vi.fn(async () => {
            if (table === organizations) return [{ isSuspended: false }];
            if (table === subscriptions) return [{ tier: "free" }];
            return [];
          }),
        };
        return query;
      }),
      insert: vi.fn((table: unknown) => ({
        values: vi.fn((values: Record<string, any>) => {
          if (table === x402PaymentEvents && values.paymentFingerprint) {
            const claimQuery: any = {
              onConflictDoNothing: vi.fn(() => claimQuery),
              returning: vi.fn(async () => {
                if (state.failClaim) throw new Error("mock database unavailable");
                const fingerprint = values.paymentFingerprint as string;
                if (state.fingerprints.has(fingerprint)) return [];
                state.fingerprints.add(fingerprint);
                state.events.push(values);
                return [{ id: "claim-row" }];
              }),
            };
            return claimQuery;
          }

          if (table === x402PaymentEvents) {
            state.events.push(values);
            return Promise.resolve();
          }

          if (table === x402Payments) {
            state.payments.push(values);
            return {
              returning: vi.fn(async () => [{ id: "mock-payment-row" }]),
            };
          }

          throw new Error("Unexpected mocked table insert");
        }),
      })),
    },
  };
});

vi.mock("drizzle-orm", () => ({
  and: vi.fn((...conditions) => ({ kind: "and", conditions })),
  eq: vi.fn((column, value) => ({ kind: "eq", column, value })),
  gte: vi.fn((column, value) => ({ kind: "gte", column, value })),
}));

vi.mock("x402/schemes", () => ({
  exact: { evm: { decodePayment: mockDecodePayment } },
}));

vi.mock("../src/facilitator/index.js", () => ({
  verify: mockVerify,
  settle: mockSettle,
}));

import { x402Middleware } from "../src/middleware/x402.js";

let requestNumber = 0;

function makeRequest(paymentHeader: string) {
  requestNumber += 1;
  const request: any = {
    id: `mock-request-${requestNumber}`,
    method: "GET",
    url: "/premium/data",
    headers: { "x-payment": paymentHeader },
    log: { error: vi.fn() },
  };
  let statusCode = 200;
  const reply: any = {
    status(code: number) {
      statusCode = code;
      return reply;
    },
    header() {
      return reply;
    },
    send() {
      return reply;
    },
  };
  return { request, reply, status: () => statusCode };
}

const config = {
  orgId: ORG_ID,
  amount: "100000",
  description: "Mock-only premium data",
};

function decodedPayload(paymentHeader: string) {
  const reordered = paymentHeader.endsWith("-reordered");
  const upperAddress = (address: string) => `0x${address.slice(2).toUpperCase()}`;
  const authorization = paymentHeader.endsWith("-reordered")
    ? {
        nonce: `0x${"A".repeat(64)}`,
        validBefore: "02000000000",
        validAfter: "000",
        value: "000100000",
        to: upperAddress(SELLER),
        from: upperAddress(PAYER),
      }
    : {
        from: PAYER,
        to: SELLER,
        value: "100000",
        validAfter: "0",
        validBefore: "2000000000",
        nonce: `0x${"a".repeat(64)}`,
      };
  return reordered
    ? { signature: `0x${"2".repeat(130)}`, authorization, extension: "ignored" }
    : { authorization, signature: `0x${"1".repeat(130)}` };
}

beforeEach(() => {
  state.events.length = 0;
  state.payments.length = 0;
  state.fingerprints.clear();
  state.failClaim = false;
  requestNumber = 0;
  mockDecodePayment.mockReset();
  mockDecodePayment.mockImplementation((header: string) => ({ payload: decodedPayload(header) }));
  mockVerify.mockReset();
  mockVerify.mockResolvedValue({ isValid: true });
  mockSettle.mockReset();
  mockSettle.mockResolvedValue({ success: true, transaction: FAKE_TX_HASH });
});

describe("x402 settlement idempotency", () => {
  it("calls settlement once for one normalized authorization despite encoding/signature differences", async () => {
    let verifyArrivals = 0;
    let releaseVerifications!: () => void;
    const bothVerified = new Promise<void>((resolve) => {
      releaseVerifications = resolve;
    });
    mockVerify.mockImplementation(async () => {
      verifyArrivals += 1;
      if (verifyArrivals === 2) releaseVerifications();
      await bothVerified;
      return { isValid: true };
    });

    const first = makeRequest("mock-payment");
    const concurrentReplay = makeRequest("mock-payment-reordered");
    const [firstResult, replayResult] = await Promise.all([
      x402Middleware(first.request, first.reply, config),
      x402Middleware(concurrentReplay.request, concurrentReplay.reply, config),
    ]);

    expect(mockVerify).toHaveBeenCalledTimes(2);
    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect([firstResult, replayResult].filter(Boolean)).toHaveLength(1);
    expect([first.status(), concurrentReplay.status()]).toContain(409);
    expect(state.fingerprints.size).toBe(1);
    expect(state.events.filter((event) => event.eventType === "x402.settlement_started")).toHaveLength(1);

    const laterReplay = makeRequest("mock-payment");
    const laterResult = await x402Middleware(laterReplay.request, laterReplay.reply, config);
    expect(laterResult).toBe(false);
    expect(laterReplay.status()).toBe(409);
    expect(mockSettle).toHaveBeenCalledTimes(1);
  });

  it("fails closed without calling settlement if the atomic claim cannot be persisted", async () => {
    state.failClaim = true;
    const call = makeRequest("mock-payment");
    const result = await x402Middleware(call.request, call.reply, config);

    expect(result).toBe(false);
    expect(call.status()).toBe(503);
    expect(mockSettle).not.toHaveBeenCalled();
    expect(state.payments).toHaveLength(0);
  });

  it("does not retry the same authorization after an ambiguous settlement result", async () => {
    mockSettle.mockRejectedValueOnce(new Error("mock facilitator timeout"));
    const first = makeRequest("mock-payment");
    const firstResult = await x402Middleware(first.request, first.reply, config);

    expect(firstResult).toBe(false);
    expect(first.status()).toBe(503);
    expect(mockSettle).toHaveBeenCalledTimes(1);

    const retry = makeRequest("mock-payment-reordered");
    const retryResult = await x402Middleware(retry.request, retry.reply, config);
    expect(retryResult).toBe(false);
    expect(retry.status()).toBe(409);
    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect(state.payments).toHaveLength(0);
  });
});
