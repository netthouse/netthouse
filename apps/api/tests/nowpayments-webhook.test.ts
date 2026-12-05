import { createHmac } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCoinPaymentsSignature } from "../src/lib/coinpayments.js";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const ATTEMPT_ID = "33333333-3333-4333-8333-333333333333";
const ATTEMPT_ID_OLD = "55555555-5555-4555-8555-555555555555";
const ATTEMPT_ID_RENEWAL = "66666666-6666-4666-8666-666666666666";
const SUBSCRIPTION_ID = "44444444-4444-4444-8444-444444444444";
const PAYMENT_ID = "np-payment-4902542814";
const INVOICE_ID = "np-invoice-123";
const ORDER_ID = `netthouse:${ORG_A}:pro:${ATTEMPT_ID}`;
const RENEWAL_ORDER_ID = `netthouse:${ORG_A}:enterprise:${ATTEMPT_ID_RENEWAL}`;
const IPN_SECRET = "mock-only-ipn-secret";
const COINPAYMENTS_CLIENT_ID = "mock-coinpayments-client";
const COINPAYMENTS_SECRET = "mock-only-coinpayments-secret";
const COINPAYMENTS_WEBHOOK_URL =
  "https://netthouse-api-sandbox-preview.onrender.com/webhooks/coinpayments";
const LIVE_WEBHOOK_URL = "https://api.netthouse.com/webhooks/coinpayments";

const { state, mockRequireOwnClerkOrg } = vi.hoisted(() => ({
  state: {
    organizations: [] as Array<Record<string, any>>,
    subscriptions: [] as Array<Record<string, any>>,
    attempts: [] as Array<Record<string, any>>,
    payments: [] as Array<Record<string, any>>,
    updateHistory: [] as Array<{
      table: string;
      values: Record<string, unknown>;
    }>,
    selectCount: 0,
    nextId: 0,
    transactionTail: Promise.resolve(),
  },
  mockRequireOwnClerkOrg: vi.fn(),
}));

vi.mock("@netthouse/db", () => {
  const column = (name: string) => ({ name });
  const organizations = {
    tableName: "organizations",
    id: column("id"),
    name: column("name"),
  };
  const subscriptions = {
    tableName: "subscriptions",
    id: column("id"),
    orgId: column("orgId"),
    tier: column("tier"),
    provider: column("provider"),
    providerPaymentId: column("providerPaymentId"),
    providerOrderId: column("providerOrderId"),
    currency: column("currency"),
    amount: column("amount"),
    status: column("status"),
    currentPeriodEnd: column("currentPeriodEnd"),
    periodSourceAttemptId: column("periodSourceAttemptId"),
  };
  const subscriptionPaymentAttempts = {
    tableName: "subscription_payment_attempts",
    id: column("id"),
    orgId: column("orgId"),
    provider: column("provider"),
    tier: column("tier"),
    providerOrderId: column("providerOrderId"),
    providerInvoiceId: column("providerInvoiceId"),
    providerPaymentId: column("providerPaymentId"),
    currency: column("currency"),
    payCurrency: column("payCurrency"),
    amount: column("amount"),
    status: column("status"),
  };
  const subscriptionPaymentAttemptPayments = {
    tableName: "subscription_payment_attempt_payments",
    id: column("id"),
    attemptId: column("attemptId"),
    provider: column("provider"),
    providerPaymentId: column("providerPaymentId"),
    parentPaymentId: column("parentPaymentId"),
    status: column("status"),
  };

  function rowsFor(table: { tableName: string }) {
    if (table.tableName === "organizations") return state.organizations;
    if (table.tableName === "subscriptions") return state.subscriptions;
    if (table.tableName === "subscription_payment_attempts")
      return state.attempts;
    if (table.tableName === "subscription_payment_attempt_payments") {
      return state.payments;
    }
    throw new Error(`Unexpected mock table: ${table.tableName}`);
  }

  function matches(condition: any, row: Record<string, any>): boolean {
    if (!condition) return true;
    if (condition.kind === "eq") {
      return row[condition.column.name] === condition.value;
    }
    if (condition.kind === "and") {
      return condition.conditions.every((part: any) => matches(part, row));
    }
    if (condition.kind === "or") {
      return condition.conditions.some((part: any) => matches(part, row));
    }
    return false;
  }

  function clone(row: Record<string, any>) {
    return { ...row };
  }

  function createDbHandle() {
    return {
      select: vi.fn(() => {
        let table: any;
        let condition: any;
        const builder: any = {
          from(value: any) {
            table = value;
            return builder;
          },
          where(value: any) {
            condition = value;
            return builder;
          },
          async limit(count: number) {
            state.selectCount += 1;
            return rowsFor(table)
              .filter((row) => matches(condition, row))
              .slice(0, count)
              .map(clone);
          },
        };
        return builder;
      }),
      insert: vi.fn((table: any) => {
        let values: any;
        let ignoreConflict = false;
        const builder: any = {
          values(value: any) {
            values = value;
            return builder;
          },
          onConflictDoNothing() {
            ignoreConflict = true;
            return builder;
          },
          async returning() {
            return insertRows(table, values, ignoreConflict);
          },
          then(resolve: any, reject: any) {
            return Promise.resolve(
              insertRows(table, values, ignoreConflict),
            ).then(resolve, reject);
          },
        };
        return builder;
      }),
      update: vi.fn((table: any) => {
        let values: Record<string, unknown>;
        let condition: any;
        const builder: any = {
          set(value: Record<string, unknown>) {
            values = value;
            return builder;
          },
          where(value: any) {
            condition = value;
            return builder;
          },
          async returning() {
            return updateRows(table, values, condition);
          },
          then(resolve: any, reject: any) {
            return Promise.resolve(updateRows(table, values, condition)).then(
              resolve,
              reject,
            );
          },
        };
        return builder;
      }),
      execute: vi.fn(async () => []),
      async transaction(callback: (tx: any) => Promise<unknown>) {
        const previous = state.transactionTail;
        let release!: () => void;
        state.transactionTail = new Promise<void>((resolve) => {
          release = resolve;
        });
        await previous;
        try {
          return await callback(createDbHandle());
        } finally {
          release();
        }
      },
    };
  }

  function insertRows(table: any, input: any, ignoreConflict: boolean) {
    const rows = rowsFor(table);
    const values = Array.isArray(input) ? input : [input];
    const inserted: Array<Record<string, any>> = [];

    for (const value of values) {
      const duplicate =
        table.tableName === "subscription_payment_attempt_payments"
          ? rows.find(
              (row) =>
                row.provider === value.provider &&
                row.providerPaymentId === value.providerPaymentId,
            )
          : table.tableName === "subscription_payment_attempts"
            ? rows.find(
                (row) =>
                  row.provider === value.provider &&
                  row.providerOrderId === value.providerOrderId,
              )
            : table.tableName === "subscriptions"
              ? rows.find((row) => row.orgId === value.orgId)
              : null;
      if (duplicate) {
        if (ignoreConflict) continue;
        throw new Error(`Duplicate mock row in ${table.tableName}`);
      }

      state.nextId += 1;
      const row = {
        id: value.id ?? `mock-row-${state.nextId}`,
        ...value,
      };
      rows.push(row);
      inserted.push(clone(row));
    }
    return inserted;
  }

  function updateRows(
    table: any,
    values: Record<string, unknown>,
    condition: any,
  ) {
    const updated: Array<Record<string, any>> = [];
    for (const row of rowsFor(table)) {
      if (!matches(condition, row)) continue;
      Object.assign(row, values);
      state.updateHistory.push({ table: table.tableName, values });
      updated.push(clone(row));
    }
    return updated;
  }

  const db = createDbHandle();
  return {
    db,
    organizations,
    subscriptions,
    subscriptionPaymentAttempts,
    subscriptionPaymentAttemptPayments,
  };
});

vi.mock("drizzle-orm", () => ({
  and: vi.fn((...conditions) => ({ kind: "and", conditions })),
  eq: vi.fn((column, value) => ({ kind: "eq", column, value })),
  or: vi.fn((...conditions) => ({ kind: "or", conditions })),
  sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({
    strings: [...strings],
    values,
  })),
}));

vi.mock("../src/lib/auth.js", () => ({
  requireOwnClerkOrg: mockRequireOwnClerkOrg,
}));

import billingRoutes from "../src/routes/billing.js";

function makeAttempt(overrides: Record<string, any> = {}) {
  return {
    id: ATTEMPT_ID,
    orgId: ORG_A,
    provider: "nowpayments",
    tier: "pro",
    providerOrderId: ORDER_ID,
    providerInvoiceId: INVOICE_ID,
    providerPaymentId: null,
    currency: "USD",
    payCurrency: "usdcbase",
    amount: "29.000000",
    status: "pending",
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    updatedAt: new Date("2026-11-01T00:00:00.000Z"),
    ...overrides,
  };
}

function makeSubscription(overrides: Record<string, any> = {}) {
  return {
    id: SUBSCRIPTION_ID,
    orgId: ORG_A,
    tier: "free",
    provider: null,
    providerPaymentId: null,
    providerOrderId: null,
    currency: null,
    amount: null,
    status: "active",
    currentPeriodEnd: null,
    periodSourceAttemptId: null,
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    updatedAt: new Date("2026-11-01T00:00:00.000Z"),
    ...overrides,
  };
}

function makePayload(overrides: Record<string, unknown> = {}) {
  return {
    payment_id: PAYMENT_ID,
    parent_payment_id: null,
    invoice_id: INVOICE_ID,
    order_id: ORDER_ID,
    payment_status: "finished",
    pay_amount: "28.90324852",
    actually_paid: "28.90324852",
    price_amount: 29,
    price_currency: "usd",
    pay_currency: "usdcbase",
    // A realistic nested field ensures signature tests catch shallow sorting.
    fee: { amount: "0.01", currency: "USDC", details: { z: 2, a: 1 } },
    ...overrides,
  };
}

function sortRecursivelyForSignature(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortRecursivelyForSignature);
  if (value === null || typeof value !== "object") return value;
  const object = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(object)
      .sort()
      .map((key) => [key, sortRecursivelyForSignature(object[key])]),
  );
}

function signatureFor(
  value: Record<string, unknown>,
  secret = IPN_SECRET,
): string {
  return createHmac("sha512", secret)
    .update(JSON.stringify(sortRecursivelyForSignature(value)))
    .digest("hex");
}

async function createApp() {
  const app = Fastify();
  await app.register(billingRoutes);
  return app;
}

async function sendWebhook(
  app: FastifyInstance,
  body: Record<string, unknown>,
  signature = signatureFor(body),
) {
  return app.inject({
    method: "POST",
    url: "/webhooks/nowpayments",
    headers: { "x-nowpayments-sig": signature },
    payload: body,
  });
}

function makeCoinPaymentsPayload(
  type = "invoiceCompleted",
  overrides: Record<string, unknown> = {},
) {
  const states: Record<string, string> = {
    invoicecreated: "Unpaid",
    invoicepending: "Pending",
    invoicepaid: "Paid",
    invoicecompleted: "Completed",
    invoicecancelled: "Cancelled",
    invoicetimedout: "TimedOut",
  };
  return {
    type,
    invoice: {
      id: "cp-invoice-1",
      amount: { total: "29.00", currencyId: "5057" },
      state: states[type.toLowerCase()] ?? "Completed",
      payments: [
        {
          state: "Completed",
          currency: { id: 1002 },
          paymentSubTotalInNativeCurrency: 2900,
          confirmedAmountInNativeCurrency: 2900,
        },
      ],
      ...overrides,
    },
  };
}

async function sendCoinPaymentsWebhook(
  app: FastifyInstance,
  payload: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  const rawBody = JSON.stringify(payload);
  const timestamp = new Date().toISOString().slice(0, 19);
  const signature = createCoinPaymentsSignature({
    method: "POST",
    url: COINPAYMENTS_WEBHOOK_URL,
    clientId: COINPAYMENTS_CLIENT_ID,
    timestamp,
    body: rawBody,
    clientSecret: COINPAYMENTS_SECRET,
  });
  return app.inject({
    method: "POST",
    url: "/webhooks/coinpayments",
    headers: {
      "content-type": "application/json",
      "x-coinpayments-client": COINPAYMENTS_CLIENT_ID,
      "x-coinpayments-timestamp": timestamp,
      "x-coinpayments-signature": signature,
      ...headers,
    },
    payload: rawBody,
  });
}

function setRenewalFixture() {
  const periodEnd = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
  state.subscriptions = [
    makeSubscription({
      tier: "pro",
      provider: "nowpayments",
      providerPaymentId: PAYMENT_ID,
      providerOrderId: ORDER_ID,
      currency: "USD",
      amount: "29.000000",
      status: "active",
      currentPeriodEnd: periodEnd,
      periodSourceAttemptId: ATTEMPT_ID_OLD,
    }),
  ];
  state.attempts = [
    makeAttempt({
      id: ATTEMPT_ID_OLD,
      providerOrderId: `netthouse:${ORG_A}:pro:${ATTEMPT_ID_OLD}`,
      providerInvoiceId: "np-old-invoice",
      providerPaymentId: PAYMENT_ID,
      status: "finished",
    }),
    makeAttempt({
      id: ATTEMPT_ID_RENEWAL,
      tier: "enterprise",
      providerOrderId: RENEWAL_ORDER_ID,
      providerInvoiceId: "np-renewal-invoice",
      providerPaymentId: null,
      amount: "299.000000",
      status: "pending",
    }),
  ];
  state.payments = [
    {
      id: "mock-old-payment-row",
      attemptId: ATTEMPT_ID_OLD,
      provider: "nowpayments",
      providerPaymentId: PAYMENT_ID,
      parentPaymentId: null,
      status: "finished",
    },
  ];
  return { periodEnd };
}

beforeEach(() => {
  vi.stubEnv("NOWPAYMENTS_MODE", "production");
  vi.stubEnv("NOWPAYMENTS_IPN_SECRET", IPN_SECRET);
  mockRequireOwnClerkOrg.mockReset();
  state.organizations = [{ id: ORG_A, name: "Test organization" }];
  state.subscriptions = [makeSubscription()];
  state.attempts = [makeAttempt()];
  state.payments = [];
  state.updateHistory = [];
  state.selectCount = 0;
  state.nextId = 0;
  state.transactionTail = Promise.resolve();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("NOWPayments subscription payment lifecycle", () => {
  it("verifies a correctly signed IPN with recursively sorted nested fields", async () => {
    const app = await createApp();
    const response = await sendWebhook(app, makePayload());

    expect(response.statusCode).toBe(200);
    expect(state.subscriptions[0]).toMatchObject({
      tier: "pro",
      status: "active",
    });
    await app.close();
  });

  describe("duplicate checkout protection", () => {
    it.each(["pro", "enterprise"] as const)(
      "rejects checkout for an already active %s plan before contacting a provider",
      async (tier) => {
        state.subscriptions = [
          makeSubscription({
            tier,
            currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          }),
        ];
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        const app = await createApp();
        const response = await app.inject({
          method: "POST",
          url: "/billing/checkout",
          payload: { orgId: ORG_A, tier, payCurrency: "usdcbase" },
        });

        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({
          error: "Selected plan is already active for this organization",
        });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(state.attempts).toHaveLength(1);
        await app.close();
      },
    );
  });

  describe("CoinPayments LTCT invoice lifecycle", () => {
    function configureCoinPayments() {
      vi.stubEnv("COINPAYMENTS_MODE", "ltct");
      vi.stubEnv("COINPAYMENTS_CLIENT_ID", COINPAYMENTS_CLIENT_ID);
      vi.stubEnv("COINPAYMENTS_CLIENT_SECRET", COINPAYMENTS_SECRET);
      vi.stubEnv("COINPAYMENTS_WEBHOOK_URL", COINPAYMENTS_WEBHOOK_URL);
      vi.stubEnv("BILLING_CRYPTO_PROVIDER", "coinpayments");
    }

    function setCoinPaymentsFixture() {
      configureCoinPayments();
      state.attempts = [
        makeAttempt({
          provider: "coinpayments",
          providerOrderId: `netthouse:${ORG_A}:pro:${ATTEMPT_ID}`,
          providerInvoiceId: "cp-invoice-1",
          providerPaymentId: null,
          payCurrency: "ltct",
          status: "pending",
        }),
      ];
      state.payments = [];
    }

    it("creates an LTCT-only invoice with the preview webhook URL", async () => {
      configureCoinPayments();
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            invoices: [
              {
                id: "cp-created-invoice",
                checkoutLink:
                  "https://www.coinpayments.net/checkout/cp-created-invoice",
              },
            ],
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        ),
      );
      vi.stubGlobal("fetch", fetchMock);
      const app = await createApp();
      const response = await app.inject({
        method: "POST",
        url: "/billing/checkout",
        headers: { host: "netthouse-api-sandbox-preview.onrender.com" },
        payload: {
          orgId: ORG_A,
          tier: "pro",
          payCurrency: "ltct",
          refundEmail: "buyer@example.com",
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        url: "https://www.coinpayments.net/checkout/cp-created-invoice",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const requestOptions = fetchMock.mock.calls[0]?.[1] as RequestInit;
      const body = JSON.parse(String(requestOptions.body)) as {
        payment: Record<string, string>;
        webhooks: Array<{
          notificationsUrl: string;
          notifications: string[];
        }>;
      };
      expect(body.payment).toEqual({
        paymentCurrency: "1002",
        refundEmail: "buyer@example.com",
      });
      expect(body.webhooks[0]).toMatchObject({
        notificationsUrl: COINPAYMENTS_WEBHOOK_URL,
        notifications: expect.arrayContaining(["invoiceCompleted"]),
      });
      expect(state.attempts.at(-1)).toMatchObject({
        provider: "coinpayments",
        payCurrency: "ltct",
        providerInvoiceId: "cp-created-invoice",
      });
      await app.close();
    });

    it("allows same-tier checkout after the current subscription period has expired", async () => {
      configureCoinPayments();
      state.subscriptions = [
        makeSubscription({
          tier: "pro",
          currentPeriodEnd: new Date(Date.now() - 1_000),
        }),
      ];
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            invoices: [
              {
                id: "cp-expired-renewal",
                checkoutLink:
                  "https://www.coinpayments.net/checkout/cp-expired-renewal",
              },
            ],
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        ),
      );
      vi.stubGlobal("fetch", fetchMock);
      const app = await createApp();
      const response = await app.inject({
        method: "POST",
        url: "/billing/checkout",
        headers: { host: "netthouse-api-sandbox-preview.onrender.com" },
        payload: {
          orgId: ORG_A,
          tier: "pro",
          payCurrency: "ltct",
          refundEmail: "buyer@example.com",
        },
      });

      expect(response.statusCode).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(state.attempts.at(-1)).toMatchObject({ tier: "pro" });
      await app.close();
    });

    it("records CoinPayments validation errors as a failed attempt without exposing them to the buyer", async () => {
      configureCoinPayments();
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            title: "One or more validation errors occurred.",
            status: 400,
            errors: {
              "payment.paymentCurrency": [
                "Currency is not available for this account.",
              ],
            },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
      );
      vi.stubGlobal("fetch", fetchMock);
      const app = await createApp();
      const response = await app.inject({
        method: "POST",
        url: "/billing/checkout",
        headers: { host: "netthouse-api-sandbox-preview.onrender.com" },
        payload: {
          orgId: ORG_A,
          tier: "pro",
          payCurrency: "ltct",
          refundEmail: "buyer@example.com",
        },
      });

      expect(response.statusCode).toBe(502);
      expect(response.json()).toEqual({
        error: "Failed to create crypto checkout",
      });
      expect(state.attempts.at(-1)).toMatchObject({
        provider: "coinpayments",
        payCurrency: "ltct",
        status: "failed",
        providerInvoiceId: null,
      });
      expect(state.subscriptions[0]).toMatchObject({ tier: "free" });
      await app.close();
    });

    it("rejects CoinPayments checkout without a valid refund email before creating an attempt", async () => {
      configureCoinPayments();
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const app = await createApp();
      const response = await app.inject({
        method: "POST",
        url: "/billing/checkout",
        headers: { host: "netthouse-api-sandbox-preview.onrender.com" },
        payload: {
          orgId: ORG_A,
          tier: "pro",
          payCurrency: "ltct",
          refundEmail: "not-an-email",
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: "A valid refund email is required for CoinPayments checkout",
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(state.attempts).toHaveLength(1);
      expect(state.subscriptions[0]).toMatchObject({ tier: "free" });
      await app.close();
    });

    it("rejects live currencies before calling CoinPayments in LTCT mode", async () => {
      configureCoinPayments();
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const app = await createApp();
      const response = await app.inject({
        method: "POST",
        url: "/billing/checkout",
        payload: { orgId: ORG_A, tier: "pro", payCurrency: "usdcbase" },
      });

      expect(response.statusCode).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(state.attempts).toHaveLength(1);
      await app.close();
    });

    it("refuses an LTCT-mode invoice on the production API host", async () => {
      configureCoinPayments();
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const app = await createApp();
      const response = await app.inject({
        method: "POST",
        url: "/billing/checkout",
        headers: { host: "api.netthouse.com" },
        payload: { orgId: ORG_A, tier: "pro", payCurrency: "ltct" },
      });

      expect(response.statusCode).toBe(503);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(state.attempts).toHaveLength(1);
      await app.close();
    });

    it("refuses production-mode invoices on the Preview API host", async () => {
      vi.stubEnv("COINPAYMENTS_MODE", "production");
      vi.stubEnv("COINPAYMENTS_CLIENT_ID", COINPAYMENTS_CLIENT_ID);
      vi.stubEnv("COINPAYMENTS_CLIENT_SECRET", COINPAYMENTS_SECRET);
      vi.stubEnv("COINPAYMENTS_WEBHOOK_URL", LIVE_WEBHOOK_URL);
      vi.stubEnv("BILLING_CRYPTO_PROVIDER", "coinpayments");
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const app = await createApp();
      const response = await app.inject({
        method: "POST",
        url: "/billing/checkout",
        headers: { host: "netthouse-api-sandbox-preview.onrender.com" },
        payload: { orgId: ORG_A, tier: "pro", payCurrency: "usdcbase" },
      });

      expect(response.statusCode).toBe(503);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(state.attempts).toHaveLength(1);
      await app.close();
    });

    it("does not advertise production currencies to a Preview hostname", async () => {
      vi.stubEnv("COINPAYMENTS_MODE", "production");
      vi.stubEnv("COINPAYMENTS_CLIENT_ID", COINPAYMENTS_CLIENT_ID);
      vi.stubEnv("COINPAYMENTS_CLIENT_SECRET", COINPAYMENTS_SECRET);
      vi.stubEnv("COINPAYMENTS_WEBHOOK_URL", LIVE_WEBHOOK_URL);
      vi.stubEnv("BILLING_CRYPTO_PROVIDER", "coinpayments");
      const app = await createApp();
      const response = await app.inject({
        method: "GET",
        url: `/billing/${ORG_A}`,
        headers: { host: "netthouse-api-sandbox-preview.onrender.com" },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().availablePayCurrencies).toEqual([]);
      await app.close();
    });

    it("activates only a signed completed invoice with exact USD amount and LTCT network", async () => {
      setCoinPaymentsFixture();
      const app = await createApp();
      const response = await sendCoinPaymentsWebhook(
        app,
        makeCoinPaymentsPayload("InvoiceCompleted"),
      );

      expect(response.statusCode).toBe(200);
      expect(state.subscriptions[0]).toMatchObject({
        tier: "pro",
        provider: "coinpayments",
        providerPaymentId: "cp-invoice-1",
        periodSourceAttemptId: ATTEMPT_ID,
      });
      expect(state.attempts[0]).toMatchObject({
        provider: "coinpayments",
        providerPaymentId: "cp-invoice-1",
        status: "finished",
      });
      expect(state.payments).toHaveLength(1);

      const periodEnd = state.subscriptions[0]!.currentPeriodEnd;
      const replay = await sendCoinPaymentsWebhook(
        app,
        makeCoinPaymentsPayload("InvoiceCompleted"),
      );
      expect(replay.statusCode).toBe(200);
      expect(state.subscriptions[0]!.currentPeriodEnd).toEqual(periodEnd);
      expect(state.payments).toHaveLength(1);
      await app.close();
    });

    it("rejects an invalid signature before looking up an invoice", async () => {
      setCoinPaymentsFixture();
      const app = await createApp();
      const response = await sendCoinPaymentsWebhook(
        app,
        makeCoinPaymentsPayload(),
        { "x-coinpayments-signature": "not-a-valid-signature" },
      );

      expect(response.statusCode).toBe(401);
      expect(state.selectCount).toBe(0);
      expect(state.subscriptions[0]).toMatchObject({ tier: "free" });
      await app.close();
    });

    it.each([
      ["wrong USD total", { amount: { total: "28.99", currencyId: "5057" } }],
      ["wrong fiat currency", { amount: { total: "29.00", currencyId: "840" } }],
      ["missing USD currency ID", { amount: { total: "29.00" } }],
      ["invoice state", { state: "Paid" }],
      [
        "underpayment marked completed",
        {
          payments: [
            {
              state: "Completed",
              currency: { id: 1002 },
              paymentSubTotalInNativeCurrency: 2900,
              confirmedAmountInNativeCurrency: 2800,
            },
          ],
        },
      ],
      [
        "missing confirmed amount",
        {
          payments: [
            {
              state: "Completed",
              currency: { id: 1002 },
              paymentSubTotalInNativeCurrency: 2900,
            },
          ],
        },
      ],
      [
        "wrong payment network",
        {
          payments: [
            {
              state: "Completed",
              currency: {
                id: 9,
                smartContract: { address: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t" },
              },
            },
          ],
        },
      ],
    ])("does not fulfill an invoice with %s", async (_label, invoiceOverride) => {
      setCoinPaymentsFixture();
      const app = await createApp();
      const response = await sendCoinPaymentsWebhook(
        app,
        makeCoinPaymentsPayload("invoiceCompleted", invoiceOverride),
      );

      expect(response.statusCode).toBe(400);
      expect(state.subscriptions[0]).toMatchObject({ tier: "free" });
      expect(state.attempts[0]).toMatchObject({
        status: "pending",
        providerPaymentId: null,
      });
      expect(state.payments).toHaveLength(0);
      await app.close();
    });

    it("records a pending invoice event without granting the paid plan", async () => {
      setCoinPaymentsFixture();
      const app = await createApp();
      const response = await sendCoinPaymentsWebhook(
        app,
        makeCoinPaymentsPayload("invoicePending"),
      );

      expect(response.statusCode).toBe(200);
      expect(state.attempts[0]).toMatchObject({ status: "confirming" });
      expect(state.subscriptions[0]).toMatchObject({ tier: "free" });
      expect(state.payments).toHaveLength(0);
      await app.close();
    });
  });

  it.each([0, "0", "0.000000", null, undefined])(
    "rejects finished payment with non-positive or missing actually_paid (%s)",
    async (actuallyPaid) => {
      const app = await createApp();
      const response = await sendWebhook(
        app,
        makePayload({ actually_paid: actuallyPaid }),
      );

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: "Finished payment amount does not meet the quoted pay_amount",
      });
      expect(state.subscriptions[0]).toMatchObject({ tier: "free" });
      expect(state.attempts[0]).toMatchObject({
        status: "pending",
        providerPaymentId: null,
      });
      expect(state.payments).toHaveLength(0);
      expect(state.updateHistory).toHaveLength(0);
      await app.close();
    },
  );

  it.each(["28.90324851", "1", "0.10000000000000000"])(
    "rejects a finished payment below the quoted crypto amount (%s)",
    async (actuallyPaid) => {
      const before = { ...state.subscriptions[0] };
      const app = await createApp();
      const response = await sendWebhook(
        app,
        makePayload({
          pay_amount:
            actuallyPaid === "0.10000000000000000"
              ? "0.10000000000000001"
              : "28.90324852",
          actually_paid: actuallyPaid,
        }),
      );

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: "Finished payment amount does not meet the quoted pay_amount",
      });
      expect(state.subscriptions[0]).toEqual(before);
      expect(state.attempts[0]).toMatchObject({
        status: "pending",
        providerPaymentId: null,
      });
      expect(state.payments).toHaveLength(0);
      expect(state.updateHistory).toHaveLength(0);
      await app.close();
    },
  );

  it.each([null, undefined, 0, "0", "not-a-number", "-1"])(
    "rejects a finished payment when pay_amount is missing or invalid (%s)",
    async (payAmount) => {
      const app = await createApp();
      const response = await sendWebhook(
        app,
        makePayload({ pay_amount: payAmount }),
      );

      expect(response.statusCode).toBe(400);
      expect(state.subscriptions[0]).toMatchObject({ tier: "free" });
      expect(state.attempts[0]).toMatchObject({
        status: "pending",
        providerPaymentId: null,
      });
      expect(state.payments).toHaveLength(0);
      await app.close();
    },
  );

  it("accepts an exact or overpaid quoted crypto amount", async () => {
    const app = await createApp();
    const response = await sendWebhook(
      app,
      makePayload({ actually_paid: "29.00000000" }),
    );

    expect(response.statusCode).toBe(200);
    expect(state.subscriptions[0]).toMatchObject({
      tier: "pro",
      periodSourceAttemptId: ATTEMPT_ID,
    });
    await app.close();
  });

  it("rejects tampering with a nested signed field before reading payment state", async () => {
    const app = await createApp();
    const signedBody = makePayload();
    const tamperedBody = makePayload({
      fee: { amount: "9.99", currency: "USDC", details: { z: 2, a: 1 } },
    });
    const response = await sendWebhook(
      app,
      tamperedBody,
      signatureFor(signedBody),
    );

    expect(response.statusCode).toBe(401);
    expect(state.selectCount).toBe(0);
    expect(state.updateHistory).toHaveLength(0);
    await app.close();
  });

  it("activates a finished payment once under concurrent and later replays", async () => {
    const app = await createApp();
    const body = makePayload();
    const [first, concurrentReplay] = await Promise.all([
      sendWebhook(app, body),
      sendWebhook(app, body),
    ]);

    expect(first.statusCode).toBe(200);
    expect(concurrentReplay.statusCode).toBe(200);
    expect(state.subscriptions[0]).toMatchObject({
      tier: "pro",
      status: "active",
      periodSourceAttemptId: ATTEMPT_ID,
      providerPaymentId: PAYMENT_ID,
    });
    expect(state.attempts[0]).toMatchObject({
      status: "finished",
      providerPaymentId: PAYMENT_ID,
    });
    expect(state.payments).toHaveLength(1);
    const periodEndAfterActivation = state.subscriptions[0]!.currentPeriodEnd;
    expect(
      state.updateHistory.filter((entry) => entry.table === "subscriptions"),
    ).toHaveLength(1);

    const laterReplay = await sendWebhook(app, body);
    expect(laterReplay.statusCode).toBe(200);
    expect(state.subscriptions[0]!.currentPeriodEnd).toEqual(
      periodEndAfterActivation,
    );
    expect(
      state.updateHistory.filter((entry) => entry.table === "subscriptions"),
    ).toHaveLength(1);
    await app.close();
  });

  it("extends a paid renewal from the existing period end and moves the source pointer", async () => {
    const { periodEnd } = setRenewalFixture();
    const app = await createApp();
    const response = await sendWebhook(
      app,
      makePayload({
        payment_id: "np-enterprise-renewal",
        invoice_id: "np-renewal-invoice",
        order_id: RENEWAL_ORDER_ID,
        price_amount: 299,
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(state.subscriptions[0]).toMatchObject({
      tier: "enterprise",
      status: "active",
      periodSourceAttemptId: ATTEMPT_ID_RENEWAL,
      providerPaymentId: "np-enterprise-renewal",
    });
    expect(state.subscriptions[0]!.currentPeriodEnd.getTime()).toBe(
      periodEnd.getTime() + 30 * 24 * 60 * 60 * 1000,
    );
    await app.close();
  });

  it("serializes concurrent successful attempts for one organization", async () => {
    const secondAttemptId = "77777777-7777-4777-8777-777777777777";
    const secondOrderId = `netthouse:${ORG_A}:enterprise:${secondAttemptId}`;
    state.attempts.push(
      makeAttempt({
        id: secondAttemptId,
        tier: "enterprise",
        providerOrderId: secondOrderId,
        providerInvoiceId: "np-second-invoice",
        amount: "299.000000",
      }),
    );
    const baseline = Date.now();
    const app = await createApp();
    const [first, second] = await Promise.all([
      sendWebhook(app, makePayload()),
      sendWebhook(
        app,
        makePayload({
          payment_id: "np-second-payment",
          invoice_id: "np-second-invoice",
          order_id: secondOrderId,
          price_amount: 299,
        }),
      ),
    ]);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    const periodEnd = state.subscriptions[0]!.currentPeriodEnd.getTime();
    expect(periodEnd).toBeGreaterThanOrEqual(
      baseline + 60 * 24 * 60 * 60 * 1000 - 1000,
    );
    expect([ATTEMPT_ID, secondAttemptId]).toContain(
      state.subscriptions[0]!.periodSourceAttemptId,
    );
    expect(
      state.updateHistory.filter((entry) => entry.table === "subscriptions"),
    ).toHaveLength(2);
    await app.close();
  });

  it("stores multiple provider payment IDs and parent IDs without extending twice", async () => {
    const app = await createApp();
    const first = await sendWebhook(app, makePayload());
    const redeposit = await sendWebhook(
      app,
      makePayload({
        payment_id: "np-redeposit-2",
        parent_payment_id: PAYMENT_ID,
        payment_status: "finished",
      }),
    );

    expect(first.statusCode).toBe(200);
    expect(redeposit.statusCode).toBe(200);
    expect(state.payments).toHaveLength(2);
    expect(state.payments[1]).toMatchObject({
      providerPaymentId: "np-redeposit-2",
      parentPaymentId: PAYMENT_ID,
    });
    expect(state.attempts[0]!.providerPaymentId).toBe(PAYMENT_ID);
    expect(
      state.updateHistory.filter((entry) => entry.table === "subscriptions"),
    ).toHaveLength(1);
    await app.close();
  });

  it("does not activate from a re-deposit alone and waits for the original payment", async () => {
    const app = await createApp();
    const reDeposit = await sendWebhook(
      app,
      makePayload({
        payment_id: "np-redeposit-first",
        parent_payment_id: "np-original-payment",
        payment_status: "finished",
      }),
    );

    expect(reDeposit.statusCode).toBe(200);
    expect(state.subscriptions[0]!.tier).toBe("free");
    expect(state.attempts[0]).toMatchObject({
      status: "partially_paid",
      providerPaymentId: null,
    });

    const originalFinished = await sendWebhook(
      app,
      makePayload({
        payment_id: "np-original-payment",
        payment_status: "finished",
      }),
    );

    expect(originalFinished.statusCode).toBe(200);
    expect(state.subscriptions[0]).toMatchObject({
      tier: "pro",
      status: "active",
      periodSourceAttemptId: ATTEMPT_ID,
      providerPaymentId: "np-original-payment",
    });
    expect(state.payments).toHaveLength(2);
    await app.close();
  });

  it("preserves the existing paid plan after a failed or refunded pending renewal", async () => {
    for (const status of ["failed", "refunded"] as const) {
      setRenewalFixture();
      const before = { ...state.subscriptions[0] };
      const app = await createApp();
      const body = makePayload({
        payment_id: `np-renewal-${status}`,
        invoice_id: "np-renewal-invoice",
        order_id: RENEWAL_ORDER_ID,
        payment_status: status,
        price_amount: 299,
      });
      const response = await sendWebhook(app, body);

      expect(response.statusCode).toBe(200);
      expect(state.attempts[1]!.status).toBe(status);
      expect(state.subscriptions[0]).toEqual(before);
      expect(
        state.updateHistory.filter((entry) => entry.table === "subscriptions"),
      ).toHaveLength(0);
      await app.close();
    }
  });

  it("immediately moves to Free when the payment that activated the current period is refunded", async () => {
    const periodEnd = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    state.subscriptions = [
      makeSubscription({
        tier: "pro",
        provider: "nowpayments",
        providerPaymentId: PAYMENT_ID,
        providerOrderId: ORDER_ID,
        currency: "USD",
        amount: "29.000000",
        status: "active",
        currentPeriodEnd: periodEnd,
        periodSourceAttemptId: ATTEMPT_ID,
      }),
    ];
    state.attempts[0] = makeAttempt({
      providerPaymentId: PAYMENT_ID,
      status: "finished",
    });
    state.payments = [
      {
        id: "mock-payment-row",
        attemptId: ATTEMPT_ID,
        provider: "nowpayments",
        providerPaymentId: PAYMENT_ID,
        parentPaymentId: null,
        status: "finished",
      },
    ];

    const app = await createApp();
    const response = await sendWebhook(
      app,
      makePayload({ payment_status: "refunded" }),
    );

    expect(response.statusCode).toBe(200);
    expect(state.subscriptions[0]).toMatchObject({
      tier: "free",
      status: "refunded",
      periodSourceAttemptId: ATTEMPT_ID,
    });
    expect(
      state.subscriptions[0]!.currentPeriodEnd.getTime(),
    ).toBeGreaterThanOrEqual(Date.now() - 1000);
    expect(state.attempts[0]!.status).toBe("refunded");
    expect(state.payments[0]!.status).toBe("refunded");
    const revokedPeriodEnd = state.subscriptions[0]!.currentPeriodEnd;
    const refundReplay = await sendWebhook(
      app,
      makePayload({ payment_status: "refunded" }),
    );
    expect(refundReplay.statusCode).toBe(200);
    expect(state.subscriptions[0]!.currentPeriodEnd).toEqual(revokedPeriodEnd);
    expect(
      state.updateHistory.filter((entry) => entry.table === "subscriptions"),
    ).toHaveLength(1);
    await app.close();
  });

  it("does not revoke a newer period when an older activating payment is refunded", async () => {
    const currentPeriodEnd = new Date(Date.now() + 25 * 24 * 60 * 60 * 1000);
    const currentAttempt = makeAttempt({
      id: ATTEMPT_ID_RENEWAL,
      tier: "enterprise",
      providerOrderId: RENEWAL_ORDER_ID,
      providerInvoiceId: "np-renewal-invoice",
      providerPaymentId: "np-renewal-success",
      amount: "299.000000",
      status: "finished",
    });
    state.subscriptions = [
      makeSubscription({
        tier: "enterprise",
        provider: "nowpayments",
        providerPaymentId: "np-renewal-success",
        providerOrderId: RENEWAL_ORDER_ID,
        currency: "USD",
        amount: "299.000000",
        status: "active",
        currentPeriodEnd,
        periodSourceAttemptId: ATTEMPT_ID_RENEWAL,
      }),
    ];
    state.attempts = [
      makeAttempt({
        id: ATTEMPT_ID_OLD,
        providerOrderId: `netthouse:${ORG_A}:pro:${ATTEMPT_ID_OLD}`,
        providerInvoiceId: "np-old-invoice",
        providerPaymentId: PAYMENT_ID,
        status: "finished",
      }),
      currentAttempt,
    ];
    state.payments = [
      {
        id: "mock-old-payment-row",
        attemptId: ATTEMPT_ID_OLD,
        provider: "nowpayments",
        providerPaymentId: PAYMENT_ID,
        parentPaymentId: null,
        status: "finished",
      },
    ];
    const before = { ...state.subscriptions[0] };

    const app = await createApp();
    const response = await sendWebhook(
      app,
      makePayload({
        payment_status: "refunded",
        order_id: `netthouse:${ORG_A}:pro:${ATTEMPT_ID_OLD}`,
        invoice_id: "np-old-invoice",
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(state.subscriptions[0]).toEqual(before);
    await app.close();
  });

  it("does not let stale waiting callbacks regress a finished payment", async () => {
    const app = await createApp();
    const success = await sendWebhook(app, makePayload());
    const periodEnd = state.subscriptions[0]!.currentPeriodEnd;
    const stale = await sendWebhook(
      app,
      makePayload({ payment_status: "waiting" }),
    );

    expect(success.statusCode).toBe(200);
    expect(stale.statusCode).toBe(200);
    expect(state.attempts[0]!.status).toBe("finished");
    expect(state.subscriptions[0]!.currentPeriodEnd).toEqual(periodEnd);
    await app.close();
  });

  it("does not activate a partially paid invoice", async () => {
    const before = { ...state.subscriptions[0] };
    const app = await createApp();
    const response = await sendWebhook(
      app,
      makePayload({ payment_status: "partially_paid" }),
    );

    expect(response.statusCode).toBe(200);
    expect(state.attempts[0]!.status).toBe("partially_paid");
    expect(state.subscriptions[0]).toEqual(before);
    await app.close();
  });

  it("rejects a payment ID already linked to another attempt", async () => {
    state.payments = [
      {
        id: "mock-owned-payment-row",
        attemptId: ATTEMPT_ID_OLD,
        provider: "nowpayments",
        providerPaymentId: PAYMENT_ID,
        parentPaymentId: null,
        status: "finished",
      },
    ];
    const app = await createApp();
    const response = await sendWebhook(app, makePayload());

    expect(response.statusCode).toBe(409);
    expect(state.subscriptions[0]!.tier).toBe("free");
    expect(state.attempts[0]!.status).toBe("pending");
    await app.close();
  });

  it("creates a separate pending invoice attempt without changing the current entitlement", async () => {
    const periodEnd = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    state.subscriptions = [
      makeSubscription({
        tier: "enterprise",
        provider: "nowpayments",
        providerPaymentId: "existing-activator",
        providerOrderId: "existing-order",
        currency: "USD",
        amount: "299.000000",
        status: "active",
        currentPeriodEnd: periodEnd,
        periodSourceAttemptId: ATTEMPT_ID_OLD,
      }),
    ];
    vi.stubEnv("NOWPAYMENTS_API_KEY", "mock-only-nowpayments-api-key");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: "mock-new-invoice-456",
        invoice_url: "https://nowpayments.example/mock-invoice",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const app = await createApp();

    const response = await app.inject({
      method: "POST",
      url: "/billing/checkout",
      payload: { orgId: ORG_A, tier: "pro" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      url: "https://nowpayments.example/mock-invoice",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.nowpayments.io/v1/invoice",
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-api-key": "mock-only-nowpayments-api-key",
        }),
      }),
    );
    const [, productionRequest] = fetchMock.mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(String(productionRequest.body))).toMatchObject({
      pay_currency: "usdcbase",
    });
    expect(state.attempts).toHaveLength(2);
    expect(state.attempts[1]).toMatchObject({
      orgId: ORG_A,
      provider: "nowpayments",
      tier: "pro",
      providerInvoiceId: "mock-new-invoice-456",
      providerPaymentId: null,
      currency: "USD",
      payCurrency: "usdcbase",
      amount: "29",
      status: "pending",
    });
    expect(state.subscriptions[0]).toMatchObject({
      tier: "enterprise",
      status: "active",
      currentPeriodEnd: periodEnd,
      periodSourceAttemptId: ATTEMPT_ID_OLD,
    });

    const billingResponse = await app.inject({
      method: "GET",
      url: `/billing/${ORG_A}`,
    });
    expect(billingResponse.statusCode).toBe(200);
    expect(billingResponse.json()).toMatchObject({
      tier: "enterprise",
      commissionPercent: 2,
      status: "active",
      availablePayCurrencies: [
        "usdcbase",
        "usdc",
        "usdcmatic",
        "usdcalgo",
        "usdcbsc",
        "usdcarb",
        "usdcop",
        "usdcsol",
        "usdcarc20",
      ],
    });
    await app.close();
  });

  it("advertises no checkout currencies when NOWPayments mode is unset", async () => {
    vi.stubEnv("NOWPAYMENTS_MODE", "");
    const app = await createApp();

    const response = await app.inject({
      method: "GET",
      url: `/billing/${ORG_A}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ availablePayCurrencies: [] });
    await app.close();
  });

  it.each([
    ["Base", "USDCBASE", "usdcbase"],
    ["Ethereum", "USDC", "usdc"],
    ["Polygon", "USDCMATIC", "usdcmatic"],
    ["Algorand", "USDCALGO", "usdcalgo"],
    ["BNB Smart Chain", "USDCBSC", "usdcbsc"],
    ["Arbitrum One", "USDCARB", "usdcarb"],
    ["Optimism", "USDCOP", "usdcop"],
    ["Solana", "USDCSOL", "usdcsol"],
    ["Avalanche C-Chain", "USDCARC20", "usdcarc20"],
  ])(
    "creates a Production invoice for the selected USDC network (%s)",
    async (_network, submittedCurrency, normalizedCurrency) => {
      vi.stubEnv("NOWPAYMENTS_API_KEY", "mock-only-nowpayments-api-key");
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({
            id: "mock-network-invoice",
            invoice_url: "https://nowpayments.example/mock-invoice",
          }),
        }),
      );
      const app = await createApp();

      const response = await app.inject({
        method: "POST",
        url: "/billing/checkout",
        payload: {
          orgId: ORG_A,
          tier: "pro",
          payCurrency: submittedCurrency,
        },
      });

      expect(response.statusCode).toBe(200);
      expect(state.attempts[1]).toMatchObject({
        payCurrency: normalizedCurrency,
        status: "pending",
      });
      const [, request] = vi.mocked(fetch).mock.calls[0] as [
        string,
        RequestInit,
      ];
      expect(JSON.parse(String(request.body))).toMatchObject({
        pay_currency: normalizedCurrency,
      });
      await app.close();
    },
  );

  it.each([
    ["bridged Polygon USDC", "maticusdce"],
    ["bridged Optimism USDC", "opusdce"],
    ["arbitrary currency", "eth"],
    ["empty currency", ""],
    ["non-string currency", 7],
  ])("rejects %s before creating an invoice", async (_label, payCurrency) => {
    vi.stubEnv("NOWPAYMENTS_API_KEY", "mock-only-nowpayments-api-key");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const app = await createApp();

    const response = await app.inject({
      method: "POST",
      url: "/billing/checkout",
      payload: { orgId: ORG_A, tier: "pro", payCurrency },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "Selected payment network is not available",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.attempts).toHaveLength(1);
    await app.close();
  });

  it("binds the selected network through the attempt and matching webhook", async () => {
    vi.stubEnv("NOWPAYMENTS_API_KEY", "mock-only-nowpayments-api-key");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          id: "selected-solana-invoice",
          invoice_url: "https://nowpayments.example/solana-invoice",
        }),
      }),
    );
    const app = await createApp();

    const checkoutResponse = await app.inject({
      method: "POST",
      url: "/billing/checkout",
      payload: { orgId: ORG_A, tier: "pro", payCurrency: "usdcsol" },
    });

    expect(checkoutResponse.statusCode).toBe(200);
    const attempt = state.attempts[1]!;
    const mismatchedWebhookResponse = await sendWebhook(
      app,
      makePayload({
        payment_id: "wrong-network-payment",
        order_id: attempt.providerOrderId,
        invoice_id: "selected-solana-invoice",
        pay_currency: "usdcbase",
      }),
    );

    expect(mismatchedWebhookResponse.statusCode).toBe(400);
    expect(attempt.status).toBe("pending");
    expect(state.subscriptions[0]!.tier).toBe("free");

    const webhookResponse = await sendWebhook(
      app,
      makePayload({
        payment_id: "selected-network-payment",
        order_id: attempt.providerOrderId,
        invoice_id: "selected-solana-invoice",
        pay_currency: "usdcsol",
      }),
    );

    expect(webhookResponse.statusCode).toBe(200);
    expect(attempt.payCurrency).toBe("usdcsol");
    expect(state.subscriptions[0]).toMatchObject({
      tier: "pro",
      providerPaymentId: "selected-network-payment",
    });
    await app.close();
  });

  it("uses only sandbox credentials, endpoints, callback, and redirects in sandbox mode", async () => {
    vi.stubEnv("NOWPAYMENTS_MODE", "sandbox");
    vi.stubEnv("NOWPAYMENTS_SANDBOX_API_KEY", "mock-sandbox-api-key");
    vi.stubEnv("NOWPAYMENTS_SANDBOX_IPN_SECRET", "mock-sandbox-ipn-secret");
    vi.stubEnv("NOWPAYMENTS_SANDBOX_PAY_CURRENCY", "usdc");
    vi.stubEnv(
      "NOWPAYMENTS_SANDBOX_IPN_URL",
      "https://api-preview.onrender.com/webhooks/nowpayments",
    );
    vi.stubEnv("NOWPAYMENTS_SANDBOX_WEB_URL", "https://web-preview.onrender.com");
    vi.stubEnv("NOWPAYMENTS_API_KEY", "live-key-must-not-be-used");
    vi.stubEnv("NOWPAYMENTS_IPN_SECRET", "live-secret-must-not-be-used");
    vi.stubEnv(
      "NOWPAYMENTS_IPN_URL",
      "https://api.netthouse.com/webhooks/nowpayments",
    );
    vi.stubEnv("WEB_URL", "https://app.netthouse.com");

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: "sandbox-invoice-123",
        invoice_url: "https://sandbox.nowpayments.example/invoice-123",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const app = await createApp();

    const response = await app.inject({
      method: "POST",
      url: "/billing/checkout",
      payload: { orgId: ORG_A, tier: "pro", payCurrency: "usdc" },
    });

    expect(response.statusCode).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api-sandbox.nowpayments.io/v1/invoice");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe(
      "mock-sandbox-api-key",
    );
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      pay_currency: "usdc",
      price_currency: "usd",
      ipn_callback_url:
        "https://api-preview.onrender.com/webhooks/nowpayments",
      success_url: "https://web-preview.onrender.com/billing?success=true",
      cancel_url: "https://web-preview.onrender.com/billing?canceled=true",
    });
    expect(state.attempts[1]).toMatchObject({
      payCurrency: "usdc",
      status: "pending",
    });
    expect(JSON.stringify(body)).not.toContain("netthouse.com");

    const billingResponse = await app.inject({
      method: "GET",
      url: `/billing/${ORG_A}`,
    });
    expect(billingResponse.json()).toMatchObject({
      availablePayCurrencies: ["usdc"],
    });
    await app.close();
  });

  it.each(["usdcmatic", "usdcbase"])(
    "does not allow sandbox checkout to override its configured network with %s",
    async (payCurrency) => {
      vi.stubEnv("NOWPAYMENTS_MODE", "sandbox");
      vi.stubEnv("NOWPAYMENTS_SANDBOX_API_KEY", "mock-sandbox-api-key");
      vi.stubEnv("NOWPAYMENTS_SANDBOX_IPN_SECRET", "mock-sandbox-ipn-secret");
      vi.stubEnv("NOWPAYMENTS_SANDBOX_PAY_CURRENCY", "usdc");
      vi.stubEnv(
        "NOWPAYMENTS_SANDBOX_IPN_URL",
        "https://api-preview.onrender.com/webhooks/nowpayments",
      );
      vi.stubEnv(
        "NOWPAYMENTS_SANDBOX_WEB_URL",
        "https://web-preview.onrender.com",
      );
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const app = await createApp();

      const response = await app.inject({
        method: "POST",
        url: "/billing/checkout",
        payload: { orgId: ORG_A, tier: "pro", payCurrency },
      });

      expect(response.statusCode).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(state.attempts).toHaveLength(1);
      await app.close();
    },
  );

  it.each(["", "usdcbase", "eth"])(
    "fails closed for an absent or unsupported sandbox currency (%s)",
    async (currency) => {
      vi.stubEnv("NOWPAYMENTS_MODE", "sandbox");
      vi.stubEnv("NOWPAYMENTS_SANDBOX_API_KEY", "mock-sandbox-api-key");
      vi.stubEnv("NOWPAYMENTS_SANDBOX_IPN_SECRET", "mock-sandbox-ipn-secret");
      vi.stubEnv("NOWPAYMENTS_SANDBOX_PAY_CURRENCY", currency);
      vi.stubEnv(
        "NOWPAYMENTS_SANDBOX_IPN_URL",
        "https://api-preview.onrender.com/webhooks/nowpayments",
      );
      vi.stubEnv(
        "NOWPAYMENTS_SANDBOX_WEB_URL",
        "https://web-preview.onrender.com",
      );

      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const app = await createApp();

      const response = await app.inject({
        method: "POST",
        url: "/billing/checkout",
        payload: { orgId: ORG_A, tier: "pro" },
      });

      expect(response.statusCode).toBe(503);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(state.attempts).toHaveLength(1);
      await app.close();
    },
  );

  it("records a sandbox provider rejection as failed without returning provider details", async () => {
    vi.stubEnv("NOWPAYMENTS_MODE", "sandbox");
    vi.stubEnv("NOWPAYMENTS_SANDBOX_API_KEY", "mock-sandbox-api-key");
    vi.stubEnv("NOWPAYMENTS_SANDBOX_IPN_SECRET", "mock-sandbox-ipn-secret");
    vi.stubEnv("NOWPAYMENTS_SANDBOX_PAY_CURRENCY", "usdc");
    vi.stubEnv(
      "NOWPAYMENTS_SANDBOX_IPN_URL",
      "https://api-preview.onrender.com/webhooks/nowpayments",
    );
    vi.stubEnv(
      "NOWPAYMENTS_SANDBOX_WEB_URL",
      "https://web-preview.onrender.com",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => ({
          code: "CURRENCY_NOT_AVAILABLE",
          message: "Sandbox currency is not available",
        }),
      }),
    );
    const app = await createApp();

    const response = await app.inject({
      method: "POST",
      url: "/billing/checkout",
      payload: { orgId: ORG_A, tier: "pro" },
    });

    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({
      error: "Failed to create crypto checkout",
    });
    expect(state.attempts[1]).toMatchObject({
      payCurrency: "usdc",
      status: "failed",
    });
    expect(state.subscriptions[0]).toMatchObject({ tier: "free" });
    await app.close();
  });

  it("fails closed when sandbox configuration is incomplete instead of using live credentials", async () => {
    vi.stubEnv("NOWPAYMENTS_MODE", "sandbox");
    vi.stubEnv("NOWPAYMENTS_SANDBOX_IPN_URL", "https://api-preview.onrender.com/webhooks/nowpayments");
    vi.stubEnv("NOWPAYMENTS_SANDBOX_WEB_URL", "https://web-preview.onrender.com");
    vi.stubEnv("NOWPAYMENTS_API_KEY", "live-key-must-not-be-used");
    vi.stubEnv("NOWPAYMENTS_IPN_SECRET", IPN_SECRET);

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const app = await createApp();

    const response = await app.inject({
      method: "POST",
      url: "/billing/checkout",
      payload: { orgId: ORG_A, tier: "pro" },
    });

    expect(response.statusCode).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.attempts).toHaveLength(1);
    await app.close();
  });

  it("fails closed when mode is missing or invalid instead of defaulting to production", async () => {
    vi.stubEnv("NOWPAYMENTS_MODE", "");
    vi.stubEnv("NOWPAYMENTS_API_KEY", "live-key-must-not-be-used");
    vi.stubEnv("NOWPAYMENTS_IPN_SECRET", IPN_SECRET);

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const app = await createApp();

    const response = await app.inject({
      method: "POST",
      url: "/billing/checkout",
      payload: { orgId: ORG_A, tier: "pro" },
    });

    expect(response.statusCode).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.attempts).toHaveLength(1);
    await app.close();
  });

  it.each([
    "https://api.netthouse.com/webhooks/nowpayments",
    "https://api.netthouse.com./webhooks/nowpayments",
  ])(
    "rejects a production callback URL in sandbox mode (%s)",
    async (sandboxIpnUrl) => {
      vi.stubEnv("NOWPAYMENTS_MODE", "sandbox");
      vi.stubEnv("NOWPAYMENTS_SANDBOX_API_KEY", "mock-sandbox-api-key");
      vi.stubEnv("NOWPAYMENTS_SANDBOX_IPN_SECRET", "mock-sandbox-ipn-secret");
      vi.stubEnv("NOWPAYMENTS_SANDBOX_IPN_URL", sandboxIpnUrl);
      vi.stubEnv(
        "NOWPAYMENTS_SANDBOX_WEB_URL",
        "https://web-preview.onrender.com",
      );

      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const app = await createApp();

      const response = await app.inject({
        method: "POST",
        url: "/billing/checkout",
        payload: { orgId: ORG_A, tier: "pro" },
      });

      expect(response.statusCode).toBe(503);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(state.attempts).toHaveLength(1);
      await app.close();
    },
  );

  it("rejects a production web redirect URL in sandbox mode", async () => {
    vi.stubEnv("NOWPAYMENTS_MODE", "sandbox");
    vi.stubEnv("NOWPAYMENTS_SANDBOX_API_KEY", "mock-sandbox-api-key");
    vi.stubEnv("NOWPAYMENTS_SANDBOX_IPN_SECRET", "mock-sandbox-ipn-secret");
    vi.stubEnv(
      "NOWPAYMENTS_SANDBOX_IPN_URL",
      "https://api-preview.onrender.com/webhooks/nowpayments",
    );
    vi.stubEnv("NOWPAYMENTS_SANDBOX_WEB_URL", "https://app.netthouse.com");

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const app = await createApp();

    const response = await app.inject({
      method: "POST",
      url: "/billing/checkout",
      payload: { orgId: ORG_A, tier: "pro" },
    });

    expect(response.statusCode).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.attempts).toHaveLength(1);
    await app.close();
  });

  it("verifies sandbox IPNs only with the sandbox IPN secret", async () => {
    vi.stubEnv("NOWPAYMENTS_MODE", "sandbox");
    vi.stubEnv("NOWPAYMENTS_SANDBOX_IPN_SECRET", "mock-sandbox-ipn-secret");
    state.attempts[0] = makeAttempt({ payCurrency: "usdc" });
    const body = makePayload({ pay_currency: "usdc" });
    const app = await createApp();

    const liveSignedResponse = await sendWebhook(app, body, signatureFor(body));
    expect(liveSignedResponse.statusCode).toBe(401);
    expect(state.selectCount).toBe(0);

    const sandboxSignedResponse = await sendWebhook(
      app,
      body,
      signatureFor(body, "mock-sandbox-ipn-secret"),
    );
    expect(sandboxSignedResponse.statusCode).toBe(200);
    expect(state.subscriptions[0]).toMatchObject({ tier: "pro", status: "active" });
    await app.close();
  });

  it("reports a paid plan without a current period as expired and fails closed", async () => {
    state.subscriptions[0] = makeSubscription({
      tier: "pro",
      status: "active",
      currentPeriodEnd: null,
    });
    const app = await createApp();
    const response = await app.inject({
      method: "GET",
      url: `/billing/${ORG_A}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      tier: "free",
      commissionPercent: 10,
      status: "expired",
    });
    expect(state.subscriptions[0]!.tier).toBe("pro");
    await app.close();
  });

  it.each([
    ["price amount", { price_amount: 28 }],
    ["price currency", { price_currency: "eur" }],
    ["pay currency", { pay_currency: "usdcsol" }],
    ["invoice ID", { invoice_id: "another-invoice" }],
  ])("rejects a mismatched %s", async (_label, override) => {
    const app = await createApp();
    const response = await sendWebhook(app, makePayload(override));

    expect(response.statusCode).toBe(400);
    expect(state.subscriptions[0]!.tier).toBe("free");
    expect(state.attempts[0]!.status).toBe("pending");
    await app.close();
  });

  it("rejects an unknown provider status instead of treating it as pending", async () => {
    const app = await createApp();
    const response = await sendWebhook(
      app,
      makePayload({ payment_status: "mystery_status" }),
    );

    expect(response.statusCode).toBe(400);
    expect(state.subscriptions[0]!.tier).toBe("free");
    expect(state.attempts[0]!.status).toBe("pending");
    await app.close();
  });

  it("rejects an order whose encoded organization differs from the stored attempt", async () => {
    const app = await createApp();
    const response = await sendWebhook(
      app,
      makePayload({
        order_id: `netthouse:${ORG_B}:pro:${ATTEMPT_ID}`,
      }),
    );

    expect(response.statusCode).toBe(404);
    expect(state.subscriptions[0]!.tier).toBe("free");
    expect(state.attempts[0]!.status).toBe("pending");
    await app.close();
  });

  it("does not extend an already active period when a different payment ID is refunded", async () => {
    const periodEnd = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    state.subscriptions[0] = makeSubscription({
      tier: "pro",
      status: "active",
      currentPeriodEnd: periodEnd,
      periodSourceAttemptId: ATTEMPT_ID,
      providerPaymentId: PAYMENT_ID,
      providerOrderId: ORDER_ID,
    });
    state.attempts[0] = makeAttempt({
      providerPaymentId: PAYMENT_ID,
      status: "finished",
    });
    state.payments = [
      {
        id: "mock-activation-payment",
        attemptId: ATTEMPT_ID,
        provider: "nowpayments",
        providerPaymentId: PAYMENT_ID,
        parentPaymentId: null,
        status: "finished",
      },
    ];
    const before = { ...state.subscriptions[0] };
    const app = await createApp();
    const response = await sendWebhook(
      app,
      makePayload({
        payment_id: "np-non-activating-redeposit",
        parent_payment_id: PAYMENT_ID,
        payment_status: "refunded",
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(state.subscriptions[0]).toEqual(before);
    expect(state.attempts[0]!.status).toBe("finished");
    await app.close();
  });
  it("does not revoke a backfilled legacy period when only the invoice ID matches a refund", async () => {
    const periodEnd = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    const legacyInvoiceId = "np-legacy-invoice-456";
    state.subscriptions[0] = makeSubscription({
      tier: "pro",
      provider: "nowpayments",
      providerPaymentId: legacyInvoiceId,
      providerOrderId: ORDER_ID,
      status: "active",
      currentPeriodEnd: periodEnd,
      periodSourceAttemptId: ATTEMPT_ID,
    });
    state.attempts[0] = makeAttempt({
      providerInvoiceId: null,
      providerPaymentId: null,
      status: "finished",
    });
    const before = { ...state.subscriptions[0] };
    const app = await createApp();
    const response = await sendWebhook(
      app,
      makePayload({
        payment_id: "np-unrelated-payment-789",
        invoice_id: legacyInvoiceId,
        payment_status: "refunded",
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(state.subscriptions[0]).toEqual(before);
    expect(state.attempts[0]!.status).toBe("finished");
    await app.close();
  });

  it("revokes a backfilled legacy period when its exact payment ID is refunded", async () => {
    const periodEnd = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
    const legacyPaymentId = "np-legacy-activating-payment-456";
    state.subscriptions[0] = makeSubscription({
      tier: "pro",
      provider: "nowpayments",
      providerPaymentId: legacyPaymentId,
      providerOrderId: ORDER_ID,
      status: "active",
      currentPeriodEnd: periodEnd,
      periodSourceAttemptId: ATTEMPT_ID,
    });
    state.attempts[0] = makeAttempt({
      providerInvoiceId: null,
      providerPaymentId: null,
      status: "finished",
    });
    const app = await createApp();
    const response = await sendWebhook(
      app,
      makePayload({
        payment_id: legacyPaymentId,
        invoice_id: "np-legacy-invoice-456",
        payment_status: "refunded",
      }),
    );

    expect(response.statusCode).toBe(200);
    expect(state.subscriptions[0]!.tier).toBe("free");
    expect(state.subscriptions[0]!.status).toBe("refunded");
    expect(state.subscriptions[0]!.currentPeriodEnd!.getTime()).toBeLessThanOrEqual(
      Date.now(),
    );
    expect(state.attempts[0]!.status).toBe("refunded");
    await app.close();
  });
});
