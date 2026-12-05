import { describe, expect, it } from "vitest";
import {
  buildCoinPaymentsInvoiceBody,
  createCoinPaymentsRequestHeaders,
  getCoinPaymentsInvoiceResponseFields,
  getCoinPaymentsProviderErrorFields,
  getCoinPaymentsConfig,
  getCoinPaymentsCurrencyId,
  getCoinPaymentsPayCurrencies,
  hasCoinPaymentsCurrency,
  hasSufficientCoinPaymentsConfirmedAmount,
  verifyCoinPaymentsWebhook,
} from "../src/lib/coinpayments.js";

const CLIENT_ID = "test-client-id";
const CLIENT_SECRET = "test-only-client-secret";
const PREVIEW_WEBHOOK_URL =
  "https://netthouse-api-sandbox-preview.onrender.com/webhooks/coinpayments";
const LIVE_WEBHOOK_URL = "https://api.netthouse.com/webhooks/coinpayments";

function envConfig(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    COINPAYMENTS_MODE: "ltct",
    COINPAYMENTS_CLIENT_ID: CLIENT_ID,
    COINPAYMENTS_CLIENT_SECRET: CLIENT_SECRET,
    COINPAYMENTS_WEBHOOK_URL: PREVIEW_WEBHOOK_URL,
    ...overrides,
  };
}

describe("CoinPayments config and currency boundaries", () => {
  it("allows only LTCT in the test mode and fixed networks in production mode", () => {
    expect(getCoinPaymentsPayCurrencies("ltct")).toEqual(["ltct"]);
    expect(getCoinPaymentsPayCurrencies("production")).toEqual([
      "usdttrc20",
      "usdcbase",
    ]);
    expect(getCoinPaymentsCurrencyId("ltct", "LTCT")).toBe("ltct");
    expect(() => getCoinPaymentsCurrencyId("ltct", "usdcbase")).toThrow();
    expect(() => getCoinPaymentsCurrencyId("production", "ethereum")).toThrow();
  });

  it("keeps the configured test webhook separate from the live host", () => {
    expect(getCoinPaymentsConfig(envConfig()).mode).toBe("ltct");
    expect(() =>
      getCoinPaymentsConfig(
        envConfig({ COINPAYMENTS_WEBHOOK_URL: LIVE_WEBHOOK_URL }),
      ),
    ).toThrow(/matching the selected mode/);
    expect(() =>
      getCoinPaymentsConfig(
        envConfig({
          COINPAYMENTS_MODE: "production",
          COINPAYMENTS_WEBHOOK_URL: PREVIEW_WEBHOOK_URL,
        }),
      ),
    ).toThrow(/matching the selected mode/);
    expect(
      getCoinPaymentsConfig(
        envConfig({
          COINPAYMENTS_MODE: "production",
          COINPAYMENTS_WEBHOOK_URL: LIVE_WEBHOOK_URL,
        }),
      ).mode,
    ).toBe("production");
  });

  it("builds an invoice with USD and a fixed LTCT payment currency", () => {
    const body = buildCoinPaymentsInvoiceBody({
      amount: 29,
      tierLabel: "Pro",
      orderId: "netthouse:org:pro:attempt",
      payCurrency: "ltct",
      refundEmail: "buyer@example.com",
      webhookUrl: PREVIEW_WEBHOOK_URL,
    });
    expect(body.currency).toBe("5057");
    expect(body.payment).toEqual({
      paymentCurrency: "1002",
      refundEmail: "buyer@example.com",
    });
    expect(body.amount.total).toBe("29.00");
    expect(body.items[0]?.customId).toBe("netthouse:org:pro:attempt");
    expect(body.webhooks[0]?.notificationsUrl).toBe(PREVIEW_WEBHOOK_URL);
    expect(body.webhooks[0]?.notifications).toContain("invoiceCompleted");
  });

  it("reads the invoice from the documented V2 invoices response array", () => {
    const invoice = {
      id: "cp-created-invoice",
      checkoutLink: "https://www.coinpayments.net/checkout/cp-created-invoice",
    };
    expect(
      getCoinPaymentsInvoiceResponseFields({ invoices: [invoice] }),
    ).toEqual(invoice);
    expect(
      getCoinPaymentsInvoiceResponseFields({ data: { invoices: [invoice] } }),
    ).toEqual(invoice);
  });

  it("extracts validation details from a CoinPayments 400 without logging secret fields", () => {
    expect(
      getCoinPaymentsProviderErrorFields({
        title: "One or more validation errors occurred.",
        status: 400,
        clientSecret: "must-not-be-logged",
        errors: {
          "payment.paymentCurrency": ["Currency is not available for this account."],
          apiKey: ["must-not-be-logged"],
        },
      }),
    ).toEqual({
      providerErrorMessage: "One or more validation errors occurred.",
      providerValidationErrors: {
        "payment.paymentCurrency": ["Currency is not available for this account."],
      },
    });
  });

  it("matches the exact contract address as well as the numeric currency id", () => {
    const usdtTronInvoice = {
      payments: [
        {
          state: "Completed",
          currency: {
            id: 9,
            smartContract: {
              address: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
            },
          },
        },
      ],
    };
    const usdcBaseInvoice = {
      payments: [
        {
          state: "Completed",
          currency: {
            id: 51,
            smartContract: {
              address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            },
          },
        },
      ],
    };
    expect(hasCoinPaymentsCurrency(usdtTronInvoice, "usdttrc20", "completed")).toBe(true);
    expect(hasCoinPaymentsCurrency(usdcBaseInvoice, "usdcbase", "completed")).toBe(true);
    expect(
      hasCoinPaymentsCurrency(
        {
          payments: [
            {
              state: "Completed",
              currency: {
                id: 51,
                smartContract: { address: "0x0000000000000000000000000000000000000001" },
              },
            },
          ],
        },
        "usdcbase",
        "completed",
      ),
    ).toBe(false);
    expect(
      hasCoinPaymentsCurrency(
        {
          payments: [
            {
              state: "Completed",
              currency: {
                id: 4,
                smartContract: {
                  address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
                },
              },
            },
          ],
        },
        "usdcbase",
        "completed",
      ),
    ).toBe(false);
    expect(hasCoinPaymentsCurrency(usdtTronInvoice, "usdttrc20", "pending")).toBe(false);
  });

  it("requires a completed confirmed native amount at least equal to its quote", () => {
    const fullPayment = {
      payments: [
        {
          state: "Completed",
          currency: { id: 1002 },
          paymentSubTotalInNativeCurrency: 2900,
          confirmedAmountInNativeCurrency: 2900,
        },
      ],
    };
    expect(
      hasSufficientCoinPaymentsConfirmedAmount(fullPayment, "ltct"),
    ).toBe(true);
    expect(
      hasSufficientCoinPaymentsConfirmedAmount(
        {
          payments: [
            {
              state: "Completed",
              currency: { id: 1002 },
              paymentSubTotalInNativeCurrency: 2900,
              confirmedAmountInNativeCurrency: 2899,
            },
          ],
        },
        "ltct",
      ),
    ).toBe(false);
    expect(
      hasSufficientCoinPaymentsConfirmedAmount(
        {
          payments: [
            {
              state: "Completed",
              currency: { id: 1002 },
              paymentSubTotalInNativeCurrency: 2900,
            },
          ],
        },
        "ltct",
      ),
    ).toBe(false);
  });
});

describe("CoinPayments webhook signature", () => {
  it("verifies the exact body and rejects a stale timestamp", () => {
    const now = new Date("2026-12-04T10:00:00.000Z");
    const timestamp = "2026-12-04T10:00:00";
    const body = '{"type":"InvoiceCompleted","invoice":{"id":"cp-1"}}';
    const headers = createCoinPaymentsRequestHeaders({
      method: "POST",
      url: PREVIEW_WEBHOOK_URL,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      body,
      now,
    });
    expect(
      verifyCoinPaymentsWebhook({
        rawBody: Buffer.from(body),
        headers: {
          ...headers,
          "X-CoinPayments-Timestamp": timestamp,
        },
        method: "POST",
        url: PREVIEW_WEBHOOK_URL,
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        now,
      }),
    ).toBe(true);
    expect(
      verifyCoinPaymentsWebhook({
        rawBody: body,
        headers: {
          ...headers,
          "X-CoinPayments-Timestamp": "2026-12-04T09:50:00",
        },
        method: "POST",
        url: PREVIEW_WEBHOOK_URL,
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        now,
      }),
    ).toBe(false);
  });

  it("rejects the wrong client ID and a body changed after signing", () => {
    const now = new Date("2026-12-04T10:00:00.000Z");
    const body = '{ "type": "InvoiceCompleted" }';
    const headers = createCoinPaymentsRequestHeaders({
      method: "POST",
      url: PREVIEW_WEBHOOK_URL,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      body,
      now,
    });
    const base = {
      headers,
      method: "POST",
      url: PREVIEW_WEBHOOK_URL,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      now,
    };
    expect(verifyCoinPaymentsWebhook({ ...base, rawBody: body })).toBe(true);
    expect(
      verifyCoinPaymentsWebhook({ ...base, rawBody: body, clientId: "other-client" }),
    ).toBe(false);
    expect(
      verifyCoinPaymentsWebhook({
        ...base,
        rawBody: '{"type":"InvoiceCompleted"}',
      }),
    ).toBe(false);
  });
});
