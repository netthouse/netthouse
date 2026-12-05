import { createHmac, timingSafeEqual } from "node:crypto";

export type CoinPaymentsMode = "ltct" | "production";
export type CoinPaymentsPayCurrency = "ltct" | "usdttrc20" | "usdcbase";

export const COINPAYMENTS_CURRENCY_IDS: Record<CoinPaymentsPayCurrency, string> = {
  // Values verified against the public CoinPayments v2 currency catalogue.
  ltct: "1002",
  usdttrc20: "9:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
  usdcbase: "51:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
};

export const COINPAYMENTS_USD_CURRENCY_ID = "5057";
export const COINPAYMENTS_API_BASE_URL = "https://a-api.coinpayments.net";
export const COINPAYMENTS_WEBHOOK_PATH = "/webhooks/coinpayments";

export type CoinPaymentsConfig = {
  mode: CoinPaymentsMode;
  clientId: string;
  clientSecret: string;
  webhookUrl: string;
  apiBaseUrl: string;
};

type CoinPaymentsConfigError = Error & { statusCode: 400 | 503 };

function configError(message: string, statusCode: 400 | 503 = 503) {
  return Object.assign(new Error(message), { statusCode }) as CoinPaymentsConfigError;
}

function requiredEnv(name: string, env: NodeJS.ProcessEnv) {
  const value = env[name]?.trim();
  if (!value) throw configError(`${name} is required for CoinPayments`);
  return value;
}

function validateWebhookUrl(value: string, mode: CoinPaymentsMode) {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw configError("COINPAYMENTS_WEBHOOK_URL must be a valid HTTPS URL");
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const pathIsValid = parsed.pathname === COINPAYMENTS_WEBHOOK_PATH;
  const liveApi = hostname === "api.netthouse.com";
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !pathIsValid ||
    (mode === "ltct" && liveApi) ||
    (mode === "production" && !liveApi)
  ) {
    throw configError(
      "COINPAYMENTS_WEBHOOK_URL must use HTTPS, the exact webhook path, and a URL matching the selected mode",
    );
  }
  return parsed.toString();
}

export function getCoinPaymentsConfig(
  env: NodeJS.ProcessEnv = process.env,
): CoinPaymentsConfig {
  const mode = env.COINPAYMENTS_MODE?.trim().toLowerCase();
  if (mode !== "ltct" && mode !== "production") {
    throw configError("COINPAYMENTS_MODE must be explicitly set to ltct or production");
  }

  const clientId = requiredEnv("COINPAYMENTS_CLIENT_ID", env);
  const clientSecret = requiredEnv("COINPAYMENTS_CLIENT_SECRET", env);
  const webhookUrl = validateWebhookUrl(
    requiredEnv("COINPAYMENTS_WEBHOOK_URL", env),
    mode,
  );
  const apiBaseUrl = (env.COINPAYMENTS_API_BASE_URL?.trim() || COINPAYMENTS_API_BASE_URL).replace(/\/+$/, "");
  let parsedApiUrl: URL;
  try {
    parsedApiUrl = new URL(apiBaseUrl);
  } catch {
    throw configError("COINPAYMENTS_API_BASE_URL must be a valid HTTPS URL");
  }
  if (
    parsedApiUrl.protocol !== "https:" ||
    parsedApiUrl.port !== "" ||
    !["a-api.coinpayments.net", "b-api.coinpayments.net", "c-api.coinpayments.net"].includes(
      parsedApiUrl.hostname.toLowerCase(),
    ) ||
    parsedApiUrl.pathname !== "/" ||
    parsedApiUrl.search ||
    parsedApiUrl.hash ||
    parsedApiUrl.username ||
    parsedApiUrl.password
  ) {
    throw configError("COINPAYMENTS_API_BASE_URL must be an official CoinPayments API instance URL");
  }

  return { mode, clientId, clientSecret, webhookUrl, apiBaseUrl };
}

export function getCoinPaymentsPayCurrencies(mode: CoinPaymentsMode) {
  return mode === "ltct" ? (["ltct"] as const) : (["usdttrc20", "usdcbase"] as const);
}

export function getCoinPaymentsCurrencyId(
  mode: CoinPaymentsMode,
  requested: unknown,
): CoinPaymentsPayCurrency {
  const allowed = getCoinPaymentsPayCurrencies(mode) as readonly string[];
  if (typeof requested !== "string" || !allowed.includes(requested.trim().toLowerCase())) {
    throw configError("Selected CoinPayments currency is not available", 400);
  }
  return requested.trim().toLowerCase() as CoinPaymentsPayCurrency;
}

export function buildCoinPaymentsInvoiceBody(input: {
  amount: number;
  tierLabel: string;
  orderId: string;
  payCurrency: CoinPaymentsPayCurrency;
  refundEmail: string;
  webhookUrl: string;
}) {
  const amount = input.amount.toFixed(2);
  return {
    currency: COINPAYMENTS_USD_CURRENCY_ID,
    items: [
      {
        customId: input.orderId,
        name: `Netthouse ${input.tierLabel} monthly plan`,
        quantity: { value: 1, type: "quantity" },
        amount,
      },
    ],
    amount: {
      breakdown: { subtotal: amount },
      total: amount,
    },
    // Fix the network in the hosted checkout; LTCT mode cannot silently offer a live coin.
    payment: {
      paymentCurrency: COINPAYMENTS_CURRENCY_IDS[input.payCurrency],
      refundEmail: input.refundEmail,
    },
    webhooks: [
      {
        notificationsUrl: input.webhookUrl,
        notifications: [
          "invoiceCreated",
          "invoicePending",
          "invoicePaid",
          "invoiceCompleted",
          "invoiceCancelled",
          "invoiceTimedOut",
        ],
      },
    ],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function getCoinPaymentsInvoiceResponseFields(value: unknown) {
  if (!isRecord(value)) return null;

  const pending: Array<{ record: Record<string, unknown>; depth: number }> = [
    { record: value, depth: 0 },
  ];
  const visited = new Set<Record<string, unknown>>();

  while (pending.length > 0) {
    const current = pending.shift()!;
    if (visited.has(current.record)) continue;
    visited.add(current.record);

    const id = current.record.id;
    const checkoutLink =
      current.record.checkoutLink ??
      current.record.checkout_url ??
      current.record.link ??
      current.record.url;
    if (
      (typeof id === "string" || typeof id === "number") &&
      typeof checkoutLink === "string"
    ) {
      return current.record;
    }

    if (current.depth >= 3) continue;
    for (const key of ["invoice", "data"]) {
      const nested = current.record[key];
      if (isRecord(nested)) {
        pending.push({ record: nested, depth: current.depth + 1 });
      }
    }
    const invoices = current.record.invoices;
    if (Array.isArray(invoices)) {
      for (const invoice of invoices) {
        if (isRecord(invoice)) {
          pending.push({ record: invoice, depth: current.depth + 1 });
        }
      }
    }
  }

  return null;
}

function sanitizeCoinPaymentsDiagnostic(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[truncated]";
  if (typeof value === "string") {
    return value
      .replace(/[\r\n\t]+/g, " ")
      .replace(
        /(api[-_ ]?key|client[-_ ]?secret|secret|token|password|authorization|signature)\s*[:=]\s*[^\s,;]+/gi,
        "$1=[redacted]",
      )
      .trim()
      .slice(0, 300);
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, 10)
      .map((entry) => sanitizeCoinPaymentsDiagnostic(entry, depth + 1));
  }
  if (!isRecord(value)) return undefined;

  const sensitiveKey =
    /(api[-_ ]?key|client[-_ ]?secret|secret|token|password|authorization|signature)/i;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !sensitiveKey.test(key))
      .slice(0, 20)
      .map(([key, entry]) => [
        key.slice(0, 80),
        sanitizeCoinPaymentsDiagnostic(entry, depth + 1),
      ]),
  );
}

export function getCoinPaymentsProviderErrorFields(value: unknown) {
  if (typeof value === "string") {
    return {
      providerErrorMessage: sanitizeCoinPaymentsDiagnostic(value),
    };
  }
  if (!isRecord(value)) return {};

  const error = isRecord(value.error) ? value.error : null;
  const data = isRecord(value.data) ? value.data : null;
  const nestedError = data && isRecord(data.error) ? data.error : null;
  const sources = [value, error, data, nestedError].filter(
    (source): source is Record<string, unknown> => source !== null,
  );
  const firstValue = (keys: string[]) => {
    for (const source of sources) {
      for (const key of keys) {
        const candidate = source[key];
        if (typeof candidate === "string" || typeof candidate === "number") {
          return candidate;
        }
      }
    }
    return undefined;
  };

  const code = firstValue(["code", "errorCode", "error_code", "statusCode"]);
  const message = firstValue([
    "message",
    "error_description",
    "detail",
    "title",
    "error",
  ]);
  const validationErrors = sources
    .map((source) =>
      source.errors ?? source.validationErrors ?? source.fieldErrors,
    )
    .find((candidate) => candidate !== undefined);

  const result: Record<string, unknown> = {};
  if (code !== undefined) {
    result.providerErrorCode = sanitizeCoinPaymentsDiagnostic(code);
  }
  if (message !== undefined) {
    result.providerErrorMessage = sanitizeCoinPaymentsDiagnostic(message);
  }
  if (validationErrors !== undefined) {
    result.providerValidationErrors = sanitizeCoinPaymentsDiagnostic(validationErrors);
  }
  return result;
}

export function createCoinPaymentsSignature(input: {
  method: string;
  url: string;
  clientId: string;
  timestamp: string;
  body: string;
  clientSecret: string;
}) {
  const message = `\ufeff${input.method.toUpperCase()}${input.url}${input.clientId}${input.timestamp}${input.body}`;
  return createHmac("sha256", input.clientSecret).update(message, "utf8").digest("base64");
}

export function createCoinPaymentsRequestHeaders(input: {
  method: string;
  url: string;
  clientId: string;
  clientSecret: string;
  body: string;
  now?: Date;
}) {
  const timestamp = (input.now ?? new Date()).toISOString().slice(0, 19);
  return {
    "Content-Type": "application/json",
    "X-CoinPayments-Client": input.clientId,
    "X-CoinPayments-Timestamp": timestamp,
    "X-CoinPayments-Signature": createCoinPaymentsSignature({
      method: input.method,
      url: input.url,
      clientId: input.clientId,
      timestamp,
      body: input.body,
      clientSecret: input.clientSecret,
    }),
  };
}

export function verifyCoinPaymentsWebhook(input: {
  rawBody: Buffer | string;
  headers: Record<string, string | string[] | undefined>;
  method: string;
  url: string;
  clientId: string;
  clientSecret: string;
  now?: Date;
  maxAgeSeconds?: number;
}) {
  const headers = Object.fromEntries(
    Object.entries(input.headers).map(([key, value]) => [
      key.toLowerCase(),
      Array.isArray(value) ? value[0] : value,
    ]),
  );
  const clientId = headers["x-coinpayments-client"];
  const timestamp = headers["x-coinpayments-timestamp"];
  const signature = headers["x-coinpayments-signature"];
  if (!clientId || !timestamp || !signature || clientId !== input.clientId) return false;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(timestamp)) return false;

  const sentAt = Date.parse(`${timestamp}Z`);
  const now = (input.now ?? new Date()).getTime();
  const maxAgeSeconds = input.maxAgeSeconds ?? 300;
  if (!Number.isFinite(sentAt) || Math.abs(now - sentAt) > maxAgeSeconds * 1000) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) return false;

  const rawBody = Buffer.isBuffer(input.rawBody)
    ? input.rawBody.toString("utf8")
    : input.rawBody;
  const expected = createCoinPaymentsSignature({
    method: input.method,
    url: input.url,
    clientId: input.clientId,
    timestamp,
    body: rawBody,
    clientSecret: input.clientSecret,
  });
  const expectedBytes = Buffer.from(expected, "ascii");
  const actualBytes = Buffer.from(signature, "ascii");
  return actualBytes.length === expectedBytes.length && timingSafeEqual(expectedBytes, actualBytes);
}

export function hasCoinPaymentsCurrency(
  invoice: Record<string, unknown>,
  expected: CoinPaymentsPayCurrency,
  requiredPaymentState?: string,
) {
  const payments = Array.isArray(invoice.payments) ? invoice.payments : [];
  const expectedId = COINPAYMENTS_CURRENCY_IDS[expected].toLowerCase();
  const expectedParts = expectedId.split(":");
  const collectStrings = (value: unknown): string[] => {
    if (typeof value === "string" || typeof value === "number") {
      return [String(value).toLowerCase()];
    }
    if (Array.isArray(value)) return value.flatMap(collectStrings);
    if (value && typeof value === "object") {
      return Object.values(value as Record<string, unknown>).flatMap(collectStrings);
    }
    return [];
  };
  return payments.some((payment) => {
    if (!payment || typeof payment !== "object" || Array.isArray(payment)) return false;
    const record = payment as Record<string, unknown>;
    const currency = record.currency;
    const currencyRecord =
      currency && typeof currency === "object" && !Array.isArray(currency)
        ? (currency as Record<string, unknown>)
        : null;
    if (
      requiredPaymentState &&
      (typeof record.state !== "string" ||
        record.state.toLowerCase() !== requiredPaymentState.toLowerCase())
    ) {
      return false;
    }
    const values = [
      record.currencyId,
      record.currency_id,
      currency,
      currencyRecord?.id,
      currencyRecord?.currencyId,
      currencyRecord?.symbol,
      currencyRecord?.code,
    ];
    const directMatch = values.some((value) =>
      typeof value === "string" || typeof value === "number"
        ? String(value).toLowerCase() === expectedId
        : false,
    );
    if (directMatch) return true;
    if (expectedParts.length === 2 && currencyRecord) {
      const idMatches = [record.currencyId, record.currency_id, currencyRecord.id].some(
        (value) =>
          (typeof value === "string" || typeof value === "number") &&
          String(value).toLowerCase() === expectedParts[0],
      );
      const contractValues = collectStrings(
        currencyRecord.smartContract ?? record.smartContract,
      );
      return idMatches && contractValues.includes(expectedParts[1]!);
    }
    return false;
  });
}

function parseCoinPaymentsInteger(value: unknown): bigint | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  }
  if (typeof value === "string" && /^\d{1,80}$/.test(value)) {
    return BigInt(value);
  }
  return null;
}

export function hasSufficientCoinPaymentsConfirmedAmount(
  invoice: Record<string, unknown>,
  expected: CoinPaymentsPayCurrency,
) {
  const payments = Array.isArray(invoice.payments) ? invoice.payments : [];
  return payments.some((payment) => {
    if (!payment || typeof payment !== "object" || Array.isArray(payment)) {
      return false;
    }
    const record = payment as Record<string, unknown>;
    if (
      !hasCoinPaymentsCurrency({ payments: [record] }, expected, "completed")
    ) {
      return false;
    }
    const quotedNativeAmount = parseCoinPaymentsInteger(
      record.paymentSubTotalInNativeCurrency,
    );
    const confirmedNativeAmount = parseCoinPaymentsInteger(
      record.confirmedAmountInNativeCurrency,
    );
    return (
      quotedNativeAmount !== null &&
      quotedNativeAmount > 0n &&
      confirmedNativeAmount !== null &&
      confirmedNativeAmount >= quotedNativeAmount
    );
  });
}
