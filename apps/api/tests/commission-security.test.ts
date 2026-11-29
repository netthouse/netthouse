import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const PAYMENT_A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const PAYMENT_A2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const PAYMENT_B1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const PAYMENT_SEPOLIA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const SELLER = "0x1111111111111111111111111111111111111111";
const FEE = "0x2222222222222222222222222222222222222222";
const PAYOUT_HASH = `0x${"c".repeat(64)}`;

const { state, mockRequireOwnClerkOrg, mockVerify } = vi.hoisted(() => ({
  state: {
    payments: [] as Array<Record<string, any>>,
    settlements: [] as Array<Record<string, any>>,
    selectTables: [] as unknown[],
    updateCalls: [] as Array<{ condition: unknown; values: Record<string, unknown> }>,
    failWrite: false,
  },
  mockRequireOwnClerkOrg: vi.fn(),
  mockVerify: vi.fn(),
}));

vi.mock("@netthouse/db", () => {
  const x402Payments = {
    id: { name: "id" },
    orgId: { name: "orgId" },
    txHash: { name: "txHash" },
    toAddress: { name: "toAddress" },
    fromAddress: { name: "fromAddress" },
    amount: { name: "amount" },
    feeAmount: { name: "feeAmount" },
    feeAddress: { name: "feeAddress" },
    network: { name: "network" },
    resource: { name: "resource" },
    commissionPaid: { name: "commissionPaid" },
    commissionPaidAt: { name: "commissionPaidAt" },
    commissionPaidTxHash: { name: "commissionPaidTxHash" },
    createdAt: { name: "createdAt" },
  };
  const x402CommissionSettlements = {
    id: { name: "id" },
    txHash: { name: "txHash" },
    orgId: { name: "orgId" },
    sellerAddress: { name: "sellerAddress" },
    feeAddress: { name: "feeAddress" },
    amountRaw: { name: "amountRaw" },
    paymentIds: { name: "paymentIds" },
    createdAt: { name: "createdAt" },
  };

  function matches(condition: any, row: Record<string, any>): boolean {
    if (!condition) return true;
    if (condition.kind === "eq") return row[condition.column.name] === condition.value;
    if (condition.kind === "inArray") return condition.values.includes(row[condition.column.name]);
    if (condition.kind === "and") return condition.conditions.every((part: any) => matches(part, row));
    if (condition.kind === "sql") {
      const address = condition.values.find((value: unknown) => typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value));
      return !address || String(row.toAddress ?? "").toLowerCase() === String(address).toLowerCase();
    }
    return true;
  }

  function project(row: Record<string, any>, selection?: Record<string, any>) {
    if (!selection) return { ...row };
    return Object.fromEntries(Object.entries(selection).map(([alias, column]) => [alias, row[column.name]]));
  }

  function selectQuery(selection?: Record<string, any>) {
    const query: any = {
      table: undefined,
      condition: undefined,
      from(table: unknown) {
        this.table = table;
        state.selectTables.push(table);
        return this;
      },
      where(condition: unknown) {
        this.condition = condition;
        return this;
      },
      orderBy() {
        return this;
      },
      limit(max: number) {
        return Promise.resolve(this.rows().slice(0, max));
      },
      rows() {
        const source = this.table === x402Payments ? state.payments : state.settlements;
        return source.filter((row) => matches(this.condition, row)).map((row) => project(row, selection));
      },
      then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
        return Promise.resolve(this.rows()).then(resolve, reject);
      },
    };
    return query;
  }

  function makeTx() {
    return {
      insert(table: unknown) {
        return {
          values: async (values: Record<string, any>) => {
            if (state.failWrite) throw new Error("mock database unavailable");
            if (table === x402CommissionSettlements) {
              if (state.settlements.some((row) => row.txHash === values.txHash)) {
                throw Object.assign(new Error("duplicate tx hash"), { code: "23505" });
              }
              state.settlements.push({ id: "settlement-1", ...values });
            }
          },
        };
      },
      update(table: unknown) {
        return {
          set(values: Record<string, unknown>) {
            return {
              where(condition: unknown) {
                state.updateCalls.push({ condition, values });
                return {
                  returning: async (selection: Record<string, any>) => {
                    if (state.failWrite) throw new Error("mock database unavailable");
                    if (table !== x402Payments) return [];
                    const updated = state.payments.filter((row) => matches(condition, row));
                    for (const row of updated) Object.assign(row, values);
                    return updated.map((row) => project(row, selection));
                  },
                };
              },
            };
          },
        };
      },
    };
  }

  const db = {
    select: vi.fn((selection?: Record<string, any>) => selectQuery(selection)),
    transaction: async (callback: (tx: ReturnType<typeof makeTx>) => Promise<unknown>) => {
      const paymentSnapshot = state.payments.map((row) => ({ ...row }));
      const settlementSnapshot = state.settlements.map((row) => ({ ...row }));
      try {
        return await callback(makeTx());
      } catch (error) {
        state.payments.splice(0, state.payments.length, ...paymentSnapshot);
        state.settlements.splice(0, state.settlements.length, ...settlementSnapshot);
        throw error;
      }
    },
  };

  return { db, x402Payments, x402CommissionSettlements };
});

vi.mock("drizzle-orm", () => ({
  and: vi.fn((...conditions) => ({ kind: "and", conditions })),
  desc: vi.fn((column) => ({ kind: "desc", column })),
  eq: vi.fn((column, value) => ({ kind: "eq", column, value })),
  inArray: vi.fn((column, values) => ({ kind: "inArray", column, values })),
  sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({ kind: "sql", strings, values })),
}));

vi.mock("../src/lib/auth.js", () => ({ requireOwnClerkOrg: mockRequireOwnClerkOrg }));
vi.mock("../src/lib/commission-verification.js", () => ({ verifyBaseUsdcCommissionTransfer: mockVerify }));

import commissionRoutes from "../src/routes/commission.js";

function payment(id: string, orgId: string, feeAmount: string, network = "base") {
  return {
    id,
    orgId,
    txHash: `0x${id.slice(0, 6).padEnd(64, "a")}`,
    fromAddress: "0x3333333333333333333333333333333333333333",
    toAddress: SELLER,
    amount: "50000.000000",
    feeAmount,
    feeAddress: FEE,
    network,
    resource: "/mock-resource",
    commissionPaid: false,
    commissionPaidAt: null,
    commissionPaidTxHash: null,
    createdAt: new Date("2026-11-29T00:00:00.000Z"),
  };
}

async function createApp() {
  const app = Fastify();
  await app.register(commissionRoutes);
  return app;
}

async function postMarkPaid(app: Awaited<ReturnType<typeof createApp>>, body: Record<string, unknown>, token = "user-a") {
  return app.inject({
    method: "POST",
    url: "/commission/mark-paid",
    headers: { authorization: `Bearer ${token}` },
    payload: body,
  });
}

beforeEach(() => {
  state.payments.length = 0;
  state.settlements.length = 0;
  state.selectTables.length = 0;
  state.updateCalls.length = 0;
  state.failWrite = false;
  state.payments.push(
    payment(PAYMENT_A1, ORG_A, "2500.000000"),
    payment(PAYMENT_A2, ORG_A, "5000.000000"),
    payment(PAYMENT_B1, ORG_B, "9000.000000"),
    payment(PAYMENT_SEPOLIA, ORG_A, "1000.000000", "base-sepolia"),
  );
  mockRequireOwnClerkOrg.mockReset();
  mockRequireOwnClerkOrg.mockImplementation(async (request: any, orgId: string) => {
    const auth = request.headers.authorization;
    if (!auth) throw { statusCode: 401, error: "Unauthorized", message: "Missing Clerk token" };
    const ownerOrg = auth === "Bearer user-a" ? ORG_A : auth === "Bearer user-b" ? ORG_B : null;
    if (ownerOrg !== orgId) throw { statusCode: 404, error: "Not Found", message: "Organization access denied" };
    return { id: orgId };
  });
  mockVerify.mockReset();
  mockVerify.mockResolvedValue({ verified: true, blockNumber: "123" });
});

describe("commission payment authorization and Base verification", () => {
  it("returns only the selected organization's unpaid Base rows", async () => {
    const app = await createApp();
    const response = await app.inject({
      method: "GET",
      url: `/commission/${SELLER}?orgId=${ORG_A}`,
      headers: { authorization: "Bearer user-a" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ orgId: ORG_A, totalUnpaid: "7500", count: 2 });
    expect(response.json().transactions.map((row: { id: string }) => row.id)).toEqual([PAYMENT_A1, PAYMENT_A2]);
    expect(mockRequireOwnClerkOrg).toHaveBeenCalledWith(expect.anything(), ORG_A);
    await app.close();
  });

  it("rejects cross-organization commission reads before querying payments", async () => {
    const app = await createApp();
    const response = await app.inject({
      method: "GET",
      url: `/commission/${SELLER}?orgId=${ORG_B}`,
      headers: { authorization: "Bearer user-a" },
    });

    expect(response.statusCode).toBe(404);
    expect(state.selectTables).toHaveLength(0);
    await app.close();
  });

  it("rejects cross-organization writes before verification or database mutation", async () => {
    const app = await createApp();
    const response = await postMarkPaid(app, {
      orgId: ORG_B,
      sellerAddress: SELLER,
      paymentTxHash: PAYOUT_HASH,
      paymentIds: [PAYMENT_B1],
    });

    expect(response.statusCode).toBe(404);
    expect(mockVerify).not.toHaveBeenCalled();
    expect(state.settlements).toHaveLength(0);
    expect(state.updateCalls).toHaveLength(0);
    await app.close();
  });

  it("rejects payment IDs from another organization without checking the chain", async () => {
    const app = await createApp();
    const response = await postMarkPaid(app, {
      orgId: ORG_A,
      sellerAddress: SELLER,
      paymentTxHash: PAYOUT_HASH,
      paymentIds: [PAYMENT_B1],
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("COMMISSION_SET_CHANGED");
    expect(mockVerify).not.toHaveBeenCalled();
    expect(state.updateCalls).toHaveLength(0);
    await app.close();
  });

  it("does not mark anything when Base reports an unverified or mismatched transfer", async () => {
    mockVerify.mockResolvedValue({ verified: false, reason: "TRANSFER_AMOUNT_MISMATCH" });
    const app = await createApp();
    const response = await postMarkPaid(app, {
      orgId: ORG_A,
      sellerAddress: SELLER,
      paymentTxHash: PAYOUT_HASH,
      paymentIds: [PAYMENT_A1, PAYMENT_A2],
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("TRANSFER_AMOUNT_MISMATCH");
    expect(mockVerify).toHaveBeenCalledWith({
      txHash: PAYOUT_HASH,
      sellerAddress: SELLER,
      feeAddress: FEE,
      amountRaw: 7500n,
    });
    expect(state.settlements).toHaveLength(0);
    expect(state.payments.filter((row) => row.orgId === ORG_A && row.network === "base" && row.commissionPaid)).toHaveLength(0);
    await app.close();
  });

  it("records only the verified organization-scoped rows and the unique payout hash", async () => {
    const app = await createApp();
    const response = await postMarkPaid(app, {
      orgId: ORG_A,
      sellerAddress: SELLER,
      paymentTxHash: PAYOUT_HASH,
      paymentIds: [PAYMENT_A1, PAYMENT_A2],
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ updated: 2, alreadyRecorded: false });
    expect(state.settlements).toHaveLength(1);
    expect(state.settlements[0]).toMatchObject({
      txHash: PAYOUT_HASH,
      orgId: ORG_A,
      sellerAddress: SELLER,
      feeAddress: FEE,
      amountRaw: "7500",
      paymentIds: [PAYMENT_A1, PAYMENT_A2],
    });
    expect(state.payments.find((row) => row.id === PAYMENT_A1)).toMatchObject({ commissionPaid: true, commissionPaidTxHash: PAYOUT_HASH });
    expect(state.payments.find((row) => row.id === PAYMENT_A2)).toMatchObject({ commissionPaid: true, commissionPaidTxHash: PAYOUT_HASH });
    expect(state.payments.find((row) => row.id === PAYMENT_B1)?.commissionPaid).toBe(false);
    expect(state.payments.find((row) => row.id === PAYMENT_SEPOLIA)?.commissionPaid).toBe(false);
    await app.close();
  });

  it("makes retries with the same verified transaction hash idempotent", async () => {
    const app = await createApp();
    const payload = {
      orgId: ORG_A,
      sellerAddress: SELLER,
      paymentTxHash: PAYOUT_HASH,
      paymentIds: [PAYMENT_A1, PAYMENT_A2],
    };

    const first = await postMarkPaid(app, payload);
    const second = await postMarkPaid(app, payload);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ updated: 2, alreadyRecorded: true });
    expect(mockVerify).toHaveBeenCalledOnce();
    expect(state.settlements).toHaveLength(1);
    expect(state.updateCalls).toHaveLength(1);
    await app.close();
  });

  it("does not let another organization reuse a previously recorded payout hash", async () => {
    const app = await createApp();
    const first = await postMarkPaid(app, {
      orgId: ORG_A,
      sellerAddress: SELLER,
      paymentTxHash: PAYOUT_HASH,
      paymentIds: [PAYMENT_A1, PAYMENT_A2],
    });
    const second = await postMarkPaid(app, {
      orgId: ORG_B,
      sellerAddress: SELLER,
      paymentTxHash: PAYOUT_HASH,
      paymentIds: [PAYMENT_B1],
    }, "user-b");

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe("TX_HASH_REPLAY");
    expect(mockVerify).toHaveBeenCalledOnce();
    expect(state.updateCalls).toHaveLength(1);
    await app.close();
  });

  it("fails closed if the database cannot persist a verified payment", async () => {
    state.failWrite = true;
    const app = await createApp();
    const response = await postMarkPaid(app, {
      orgId: ORG_A,
      sellerAddress: SELLER,
      paymentTxHash: PAYOUT_HASH,
      paymentIds: [PAYMENT_A1, PAYMENT_A2],
    });

    expect(response.statusCode).toBe(503);
    expect(response.json().code).toBe("COMMISSION_RECORDING_FAILED");
    expect(state.settlements).toHaveLength(0);
    expect(state.payments.find((row) => row.id === PAYMENT_A1)?.commissionPaid).toBe(false);
    expect(state.payments.find((row) => row.id === PAYMENT_A2)?.commissionPaid).toBe(false);
    await app.close();
  });
});
