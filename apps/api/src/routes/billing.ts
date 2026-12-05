import { createHmac, timingSafeEqual } from "node:crypto";
import { FastifyInstance } from "fastify";
import { and, eq, sql } from "drizzle-orm";
import {
  db,
  organizations,
  subscriptionPaymentAttemptPayments,
  subscriptionPaymentAttempts,
  subscriptions,
} from "@netthouse/db";
import { requireOwnClerkOrg } from "../lib/auth.js";
import {
  getEffectiveSubscriptionTier,
  isPaidSubscriptionExpired,
} from "../lib/subscription-entitlement.js";
import {
  buildCoinPaymentsInvoiceBody,
  COINPAYMENTS_USD_CURRENCY_ID,
  getCoinPaymentsInvoiceResponseFields,
  getCoinPaymentsProviderErrorFields,
  getCoinPaymentsConfig,
  getCoinPaymentsCurrencyId,
  getCoinPaymentsPayCurrencies,
  createCoinPaymentsRequestHeaders,
  hasCoinPaymentsCurrency,
  hasSufficientCoinPaymentsConfirmedAmount,
  verifyCoinPaymentsWebhook,
} from "../lib/coinpayments.js";

const NOWPAYMENTS_PRODUCTION_API = "https://api.nowpayments.io/v1";
const NOWPAYMENTS_SANDBOX_API = "https://api-sandbox.nowpayments.io/v1";
const NOWPAYMENTS_PRODUCTION_IPN_URL =
  "https://api.netthouse.com/webhooks/nowpayments";
const NOWPAYMENTS_PRODUCTION_WEB_URL = "https://app.netthouse.com";
const NOWPAYMENTS_PRODUCTION_CURRENCY = "usdcbase";
const SUPPORTED_NOWPAYMENTS_PRODUCTION_CURRENCIES = [
  "usdcbase",
  "usdc",
  "usdcmatic",
  "usdcalgo",
  "usdcbsc",
  "usdcarb",
  "usdcop",
  "usdcsol",
  "usdcarc20",
] as const;
const SUPPORTED_NOWPAYMENTS_PRODUCTION_CURRENCY_SET = new Set<string>(
  SUPPORTED_NOWPAYMENTS_PRODUCTION_CURRENCIES,
);
const SUPPORTED_NOWPAYMENTS_SANDBOX_CURRENCIES = new Set([
  "usdc",
  "usdcmatic",
]);
const PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

const TIERS = {
  free: { name: "Free", price: 0, commissionPercent: 10 },
  pro: { name: "Pro", price: 29, commissionPercent: 5 },
  enterprise: { name: "Enterprise", price: 299, commissionPercent: 2 },
} as const;

type PaidTier = "pro" | "enterprise";
type CryptoCheckoutProvider = "nowpayments" | "coinpayments";
type NowPaymentsMode = "production" | "sandbox";
type NowPaymentsConfig = {
  apiBaseUrl: string;
  apiKey: string;
  ipnCallbackUrl: string;
  webBaseUrl: string;
  payCurrency: string;
};
const PAYMENT_STATUSES = [
  "waiting",
  "confirming",
  "confirmed",
  "sending",
  "partially_paid",
  "finished",
  "failed",
  "refunded",
  "expired",
] as const;
type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

const PAYMENT_STATUS_SET = new Set<string>(PAYMENT_STATUSES);
const UUID_PATTERN = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const ORDER_ID_PATTERN = new RegExp(
  `^netthouse:(${UUID_PATTERN}):(pro|enterprise):(${UUID_PATTERN})$`,
  "i",
);

function configurationError(message: string) {
  return Object.assign(new Error(message), { statusCode: 503 });
}

function requiredEnvironmentValue(name: string) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw configurationError(
      `${name} is required for the selected NOWPayments mode`,
    );
  }
  return value;
}

function invalidPayCurrencyError() {
  return Object.assign(
    new Error("Selected USDC network is not available"),
    { statusCode: 400 },
  );
}

function normalizeCoinPaymentsRefundEmail(value: unknown) {
  if (typeof value !== "string") return null;
  const email = value.trim();
  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return null;
  }
  return email;
}

function normalizeHostname(value: string) {
  return value.toLowerCase().replace(/\.$/, "");
}

function coinPaymentsHostMatches(requestHost: string, webhookUrl: string) {
  return (
    normalizeHostname(requestHost) ===
    normalizeHostname(new URL(webhookUrl).hostname)
  );
}

function getSandboxPayCurrency(requestedPayCurrency?: unknown) {
  const currency = requiredEnvironmentValue(
    "NOWPAYMENTS_SANDBOX_PAY_CURRENCY",
  ).toLowerCase();
  if (!SUPPORTED_NOWPAYMENTS_SANDBOX_CURRENCIES.has(currency)) {
    throw configurationError(
      "NOWPAYMENTS_SANDBOX_PAY_CURRENCY must be usdc or usdcmatic",
    );
  }
  if (requestedPayCurrency !== undefined) {
    if (
      typeof requestedPayCurrency !== "string" ||
      requestedPayCurrency.trim().toLowerCase() !== currency
    ) {
      throw invalidPayCurrencyError();
    }
  }
  return currency;
}

function getProductionPayCurrency(requestedPayCurrency?: unknown) {
  if (requestedPayCurrency === undefined) {
    // Keep existing clients on the current Base route during staggered deploys.
    return NOWPAYMENTS_PRODUCTION_CURRENCY;
  }
  if (typeof requestedPayCurrency !== "string") {
    throw invalidPayCurrencyError();
  }

  const currency = requestedPayCurrency.trim().toLowerCase();
  if (!SUPPORTED_NOWPAYMENTS_PRODUCTION_CURRENCY_SET.has(currency)) {
    throw invalidPayCurrencyError();
  }
  return currency;
}

function sandboxUrl(name: string, value: string, expectedPath: string | null) {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw configurationError(`${name} must be a valid HTTPS URL`);
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const productionHosts = new Set([
    "api.netthouse.com",
    "app.netthouse.com",
    "netthouse.com",
    "www.netthouse.com",
  ]);
  const validPath =
    expectedPath === null
      ? parsed.pathname === "/"
      : parsed.pathname === expectedPath;
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    productionHosts.has(hostname) ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    !validPath
  ) {
    throw configurationError(
      `${name} must use HTTPS, a non-production host, and the expected path`,
    );
  }

  return expectedPath === null ? parsed.origin : parsed.toString();
}

function getNowPaymentsMode(): NowPaymentsMode | null {
  const mode = process.env.NOWPAYMENTS_MODE?.trim().toLowerCase();
  return mode === "sandbox" || mode === "production" ? mode : null;
}

function getAvailablePayCurrencies(requestHost?: string) {
  const provider = process.env.BILLING_CRYPTO_PROVIDER?.trim().toLowerCase();
  if (provider && provider !== "nowpayments" && provider !== "coinpayments") {
    return [];
  }
  if (provider === "coinpayments") {
    try {
      const config = getCoinPaymentsConfig();
      if (requestHost && !coinPaymentsHostMatches(requestHost, config.webhookUrl)) {
        return [];
      }
      return [...getCoinPaymentsPayCurrencies(config.mode)];
    } catch {
      return [];
    }
  }

  const mode = getNowPaymentsMode();
  if (mode === "production") {
    return [...SUPPORTED_NOWPAYMENTS_PRODUCTION_CURRENCIES];
  }
  if (mode === "sandbox") {
    const currency = process.env.NOWPAYMENTS_SANDBOX_PAY_CURRENCY
      ?.trim()
      .toLowerCase();
    return currency && SUPPORTED_NOWPAYMENTS_SANDBOX_CURRENCIES.has(currency)
      ? [currency]
      : [];
  }
  return [];
}

function getNowPaymentsConfig(requestedPayCurrency?: unknown): NowPaymentsConfig {
  const mode = getNowPaymentsMode();
  if (!mode) {
    throw configurationError(
      "NOWPAYMENTS_MODE must be explicitly set to sandbox or production",
    );
  }

  if (mode === "sandbox") {
    requiredEnvironmentValue("NOWPAYMENTS_SANDBOX_IPN_SECRET");
    const ipnCallbackUrl = sandboxUrl(
      "NOWPAYMENTS_SANDBOX_IPN_URL",
      requiredEnvironmentValue("NOWPAYMENTS_SANDBOX_IPN_URL"),
      "/webhooks/nowpayments",
    );
    const webBaseUrl = sandboxUrl(
      "NOWPAYMENTS_SANDBOX_WEB_URL",
      requiredEnvironmentValue("NOWPAYMENTS_SANDBOX_WEB_URL"),
      null,
    );
    return {
      apiBaseUrl: NOWPAYMENTS_SANDBOX_API,
      apiKey: requiredEnvironmentValue("NOWPAYMENTS_SANDBOX_API_KEY"),
      ipnCallbackUrl,
      webBaseUrl,
      payCurrency: getSandboxPayCurrency(requestedPayCurrency),
    };
  }

  requiredEnvironmentValue("NOWPAYMENTS_IPN_SECRET");
  return {
    apiBaseUrl: NOWPAYMENTS_PRODUCTION_API,
    apiKey: requiredEnvironmentValue("NOWPAYMENTS_API_KEY"),
    ipnCallbackUrl:
      process.env.NOWPAYMENTS_IPN_URL?.trim() ||
      NOWPAYMENTS_PRODUCTION_IPN_URL,
    webBaseUrl:
      (process.env.WEB_URL?.trim() || NOWPAYMENTS_PRODUCTION_WEB_URL).replace(
        /\/+$/,
        "",
      ),
    payCurrency: getProductionPayCurrency(requestedPayCurrency),
  };
}

function getIpnSecretForSelectedMode() {
  const mode = getNowPaymentsMode();
  if (mode === "sandbox") {
    return process.env.NOWPAYMENTS_SANDBOX_IPN_SECRET?.trim() || null;
  }
  if (mode === "production") {
    return process.env.NOWPAYMENTS_IPN_SECRET?.trim() || null;
  }
  return null;
}

function sortKeysRecursively(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysRecursively);
  if (value === null || typeof value !== "object") return value;

  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, sortKeysRecursively(record[key])]),
  );
}

function sortedJson(value: Record<string, unknown>) {
  return JSON.stringify(sortKeysRecursively(value));
}

function safeProviderErrorField(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const sanitized = String(value)
    .replace(/[\r\n\t]+/g, " ")
    .replace(
      /(api[-_ ]?key|ipn[-_ ]?secret|secret|token)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[redacted]",
    )
    .trim()
    .slice(0, 240);
  return sanitized || undefined;
}

function getProviderErrorFields(data: Record<string, unknown>) {
  return {
    providerErrorCode: safeProviderErrorField(
      data.code ?? data.error_code ?? data.statusCode,
    ),
    providerErrorMessage: safeProviderErrorField(
      data.message ?? data.error_description ?? data.error,
    ),
  };
}

function verifySignature(
  payload: Record<string, unknown>,
  signature: string | undefined,
) {
  const secret = getIpnSecretForSelectedMode();
  if (!secret || !signature || !/^[0-9a-f]{128}$/i.test(signature))
    return false;

  const expected = createHmac("sha512", secret)
    .update(sortedJson(payload))
    .digest();
  const actual = Buffer.from(signature, "hex");
  return actual.length === expected.length && timingSafeEqual(expected, actual);
}

function parsePaymentStatus(value: unknown): PaymentStatus | null {
  if (typeof value !== "string") return null;
  const normalized = value.toLowerCase();
  return PAYMENT_STATUS_SET.has(normalized)
    ? (normalized as PaymentStatus)
    : null;
}

function parseOrderId(value: string) {
  const match = ORDER_ID_PATTERN.exec(value);
  if (!match) return null;
  return {
    orgId: match[1]!.toLowerCase(),
    tier: match[2]!.toLowerCase() as PaidTier,
  };
}

function parseDecimalMicros(value: unknown): bigint | null {
  const raw =
    typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : typeof value === "string"
        ? value.trim()
        : null;
  if (!raw) return null;

  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(raw);
  if (!match) return null;
  return (
    BigInt(match[1]!) * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0"))
  );
}

type ExactDecimal = { coefficient: bigint; scale: number };

function parseExactDecimal(value: unknown): ExactDecimal | null {
  const raw =
    typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : typeof value === "string"
        ? value.trim()
        : null;
  if (!raw || raw.length > 128) return null;

  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(raw);
  if (!match) return null;

  const fraction = match[2] ?? "";
  const exponent = Number(match[3] ?? "0");
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 30) return null;

  const digits = `${match[1]}${fraction}`;
  let coefficient: bigint;
  try {
    coefficient = BigInt(digits);
  } catch {
    return null;
  }

  let scale = fraction.length - exponent;
  if (scale < 0) {
    if (digits.length - scale > 128) return null;
    coefficient *= 10n ** BigInt(-scale);
    scale = 0;
  }
  if (scale > 30) return null;

  while (scale > 0 && coefficient % 10n === 0n) {
    coefficient /= 10n;
    scale -= 1;
  }
  return { coefficient, scale };
}

function decimalIsAtLeast(actual: ExactDecimal, expected: ExactDecimal) {
  const scale = Math.max(actual.scale, expected.scale);
  const actualUnits = actual.coefficient * 10n ** BigInt(scale - actual.scale);
  const expectedUnits =
    expected.coefficient * 10n ** BigInt(scale - expected.scale);
  return actualUnits >= expectedUnits;
}

const NONTERMINAL_STATUS_RANK: Record<
  "waiting" | "confirming" | "confirmed" | "sending" | "partially_paid",
  number
> = {
  waiting: 0,
  partially_paid: 1,
  confirming: 2,
  confirmed: 3,
  sending: 4,
};

function mergePaymentStatus(
  current: string | null | undefined,
  incoming: PaymentStatus,
): PaymentStatus {
  if (current === "refunded" || incoming === "refunded") return "refunded";
  if (current === "finished" || incoming === "finished") return "finished";
  if (incoming === "failed" || incoming === "expired") return incoming;
  if (current === "failed" || current === "expired") {
    return current as PaymentStatus;
  }

  const currentRank =
    current && current in NONTERMINAL_STATUS_RANK
      ? NONTERMINAL_STATUS_RANK[current as keyof typeof NONTERMINAL_STATUS_RANK]
      : -1;
  return NONTERMINAL_STATUS_RANK[
    incoming as keyof typeof NONTERMINAL_STATUS_RANK
  ] >= currentRank
    ? incoming
    : (current as PaymentStatus);
}

type WebhookOutcome =
  { received: true } | { error: string; statusCode: number };

export default async function billingRoutes(fastify: FastifyInstance) {
  fastify.get("/billing/:orgId", async (request) => {
    const { orgId } = request.params as { orgId: string };
    await requireOwnClerkOrg(request, orgId);
    const [sub] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.orgId, orgId))
      .limit(1);
    const now = new Date();
    const tier = getEffectiveSubscriptionTier(
      sub?.tier,
      sub?.currentPeriodEnd,
      now,
    );
    const expired = isPaidSubscriptionExpired(
      sub?.tier,
      sub?.currentPeriodEnd,
      now,
    );

    return {
      tier,
      commissionPercent: TIERS[tier].commissionPercent,
      availablePayCurrencies: getAvailablePayCurrencies(request.hostname),
      // Payment-attempt status is no longer exposed as entitlement status.
      status: expired
        ? "expired"
        : sub?.status === "refunded" && tier === "free"
          ? "refunded"
          : "active",
      currentPeriodEnd: sub?.currentPeriodEnd ?? null,
    };
  });

  fastify.post("/billing/checkout", async (request, reply) => {
    const {
      orgId,
      tier,
      payCurrency,
      refundEmail: rawRefundEmail,
    } = request.body as {
      orgId?: string;
      tier?: string;
      payCurrency?: unknown;
      refundEmail?: unknown;
    };
    if (!orgId || (tier !== "pro" && tier !== "enterprise")) {
      return reply
        .status(400)
        .send({ error: "Only Pro and Enterprise checkout is available" });
    }
    await requireOwnClerkOrg(request, orgId);
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    if (!org)
      return reply.status(404).send({ error: "Organization not found" });

    const [currentSubscription] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.orgId, orgId))
      .limit(1);
    const currentTier = getEffectiveSubscriptionTier(
      currentSubscription?.tier,
      currentSubscription?.currentPeriodEnd,
    );
    if (currentTier === tier) {
      return reply.status(409).send({
        error: "Selected plan is already active for this organization",
      });
    }

    const configuredProvider = process.env.BILLING_CRYPTO_PROVIDER
      ?.trim()
      .toLowerCase();
    const provider: CryptoCheckoutProvider =
      configuredProvider === "coinpayments" ? "coinpayments" : "nowpayments";
    if (
      configuredProvider &&
      configuredProvider !== "coinpayments" &&
      configuredProvider !== "nowpayments"
    ) {
      return reply.status(503).send({ error: "Crypto checkout is not configured" });
    }

    let nowPaymentsConfig: NowPaymentsConfig | null = null;
    let coinPaymentsConfig: ReturnType<typeof getCoinPaymentsConfig> | null = null;
    let selectedCoinPaymentsCurrency: ReturnType<typeof getCoinPaymentsCurrencyId> | null = null;
    try {
      if (provider === "coinpayments") {
        coinPaymentsConfig = getCoinPaymentsConfig();
        selectedCoinPaymentsCurrency = getCoinPaymentsCurrencyId(
          coinPaymentsConfig.mode,
          payCurrency,
        );
      } else {
        nowPaymentsConfig = getNowPaymentsConfig(payCurrency);
      }
    } catch (error) {
      if (
        error !== null &&
        typeof error === "object" &&
        "statusCode" in error &&
        error.statusCode === 400
      ) {
        return reply
          .status(400)
          .send({ error: "Selected payment network is not available" });
      }
      request.log.error({ error }, "Crypto payment configuration is unavailable");
      return reply.status(503).send({
        error: "Crypto checkout is not configured for the selected environment",
      });
    }
    if (provider === "coinpayments") {
      if (
        !coinPaymentsHostMatches(
          request.hostname,
          coinPaymentsConfig!.webhookUrl,
        )
      ) {
        return reply.status(503).send({
          error: "CoinPayments checkout is not enabled on this API environment",
        });
      }
    }
    let coinPaymentsRefundEmail = "";
    if (provider === "coinpayments") {
      const refundEmail = normalizeCoinPaymentsRefundEmail(rawRefundEmail);
      if (!refundEmail) {
        return reply.status(400).send({
          error: "A valid refund email is required for CoinPayments checkout",
        });
      }
      coinPaymentsRefundEmail = refundEmail;
    }
    const plan = TIERS[tier as PaidTier];
    const attemptId = crypto.randomUUID();
    const orderId = `netthouse:${orgId}:${tier}:${crypto.randomUUID()}`;
    const now = new Date();

    // Keep checkout state independent from the currently paid subscription period.
    await db.insert(subscriptionPaymentAttempts).values({
      id: attemptId,
      orgId,
      provider,
      tier,
      providerOrderId: orderId,
      providerInvoiceId: null,
      providerPaymentId: null,
      currency: "USD",
      payCurrency:
        provider === "coinpayments"
          ? selectedCoinPaymentsCurrency
          : nowPaymentsConfig!.payCurrency,
      amount: String(plan.price),
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });

    if (provider === "coinpayments") {
      const config = coinPaymentsConfig!;
      const currency = selectedCoinPaymentsCurrency!;
      const requestUrl = `${config.apiBaseUrl}/api/v2/merchant/invoices`;
      const requestBody = JSON.stringify(
        buildCoinPaymentsInvoiceBody({
          amount: plan.price,
          tierLabel: plan.name,
          orderId,
          payCurrency: currency,
          refundEmail: coinPaymentsRefundEmail,
          webhookUrl: config.webhookUrl,
        }),
      );

      let response: Response;
      try {
        response = await fetch(requestUrl, {
          method: "POST",
          headers: createCoinPaymentsRequestHeaders({
            method: "POST",
            url: requestUrl,
            clientId: config.clientId,
            clientSecret: config.clientSecret,
            body: requestBody,
          }),
          body: requestBody,
          signal: AbortSignal.timeout(15_000),
        });
      } catch (error) {
        request.log.error({ error, orderId }, "CoinPayments invoice request failed");
        await db
          .update(subscriptionPaymentAttempts)
          .set({ status: "failed", updatedAt: new Date() })
          .where(eq(subscriptionPaymentAttempts.id, attemptId));
        return reply.status(502).send({ error: "Failed to create crypto checkout" });
      }

      let responseData: unknown = {};
      try {
        const responseText = await response.text();
        if (responseText.trim()) {
          try {
            responseData = JSON.parse(responseText) as unknown;
          } catch {
            responseData = responseText;
          }
        }
      } catch {
        // An unreadable provider response is handled as a failed invoice attempt.
      }
      const invoiceResponse = getCoinPaymentsInvoiceResponseFields(responseData);
      const invoiceId = invoiceResponse?.id;
      const checkoutLink =
        invoiceResponse?.checkoutLink ??
        invoiceResponse?.checkout_url ??
        invoiceResponse?.link ??
        invoiceResponse?.url;
      let safeCheckoutLink: string | null = null;
      if (typeof checkoutLink === "string") {
        try {
          const parsed = new URL(checkoutLink);
          if (
            parsed.protocol === "https:" &&
            (parsed.hostname === "coinpayments.net" ||
              parsed.hostname.endsWith(".coinpayments.net"))
          ) {
            safeCheckoutLink = parsed.toString();
          }
        } catch {
          // The response is rejected below if the provider link is malformed.
        }
      }

      if (
        !response.ok ||
        (typeof invoiceId !== "string" && typeof invoiceId !== "number") ||
        String(invoiceId).length === 0 ||
        String(invoiceId).length > 255 ||
        !safeCheckoutLink
      ) {
        request.log.error(
          {
            status: response.status,
            orderId,
            ...getCoinPaymentsProviderErrorFields(responseData),
          },
          "CoinPayments invoice creation failed",
        );
        await db
          .update(subscriptionPaymentAttempts)
          .set({ status: "failed", updatedAt: new Date() })
          .where(eq(subscriptionPaymentAttempts.id, attemptId));
        return reply.status(502).send({ error: "Failed to create crypto checkout" });
      }

      await db
        .update(subscriptionPaymentAttempts)
        .set({ providerInvoiceId: String(invoiceId), updatedAt: new Date() })
        .where(eq(subscriptionPaymentAttempts.id, attemptId));
      return { url: safeCheckoutLink };
    }

    let response: Response;
    try {
      response = await fetch(`${nowPaymentsConfig!.apiBaseUrl}/invoice`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": nowPaymentsConfig!.apiKey,
        },
        body: JSON.stringify({
          price_amount: plan.price,
          price_currency: "usd",
          pay_currency: nowPaymentsConfig!.payCurrency,
          order_id: orderId,
          order_description: `Netthouse ${plan.name} monthly plan for ${org.name}`,
          ipn_callback_url: nowPaymentsConfig!.ipnCallbackUrl,
          success_url: `${nowPaymentsConfig!.webBaseUrl}/billing?success=true`,
          cancel_url: `${nowPaymentsConfig!.webBaseUrl}/billing?canceled=true`,
        }),
      });
    } catch (error) {
      request.log.error(
        { error, orderId },
        "NOWPayments invoice request failed",
      );
      await db
        .update(subscriptionPaymentAttempts)
        .set({ status: "failed", updatedAt: new Date() })
        .where(eq(subscriptionPaymentAttempts.id, attemptId));
      return reply
        .status(502)
        .send({ error: "Failed to create crypto checkout" });
    }

    let data: {
      id?: string | number;
      invoice_url?: string;
      [key: string]: unknown;
    } = {};
    try {
      data = (await response.json()) as typeof data;
    } catch {
      // Treat an unreadable provider response as a failed attempt.
    }

    if (data.id != null) {
      await db
        .update(subscriptionPaymentAttempts)
        .set({ providerInvoiceId: String(data.id), updatedAt: new Date() })
        .where(eq(subscriptionPaymentAttempts.id, attemptId));
    }

    if (
      !response.ok ||
      !data.invoice_url ||
      data.id == null ||
      String(data.id).length > 255
    ) {
      request.log.error(
        {
          status: response.status,
          orderId,
          ...getProviderErrorFields(data),
        },
        "NOWPayments invoice creation failed",
      );
      await db
        .update(subscriptionPaymentAttempts)
        .set({ status: "failed", updatedAt: new Date() })
        .where(eq(subscriptionPaymentAttempts.id, attemptId));
      return reply
        .status(502)
        .send({ error: "Failed to create crypto checkout" });
    }

    return { url: data.invoice_url };
  });

  fastify.post("/webhooks/nowpayments", async (request, reply) => {
    const rawPayload = request.body;
    if (
      rawPayload === null ||
      typeof rawPayload !== "object" ||
      Array.isArray(rawPayload)
    ) {
      return reply.status(400).send({ error: "Invalid payment payload" });
    }
    const payload = rawPayload as Record<string, unknown>;
    const signature = request.headers["x-nowpayments-sig"];
    if (
      !verifySignature(
        payload,
        typeof signature === "string" ? signature : undefined,
      )
    ) {
      return reply.status(401).send({ error: "Invalid IPN signature" });
    }

    const paymentId =
      payload.payment_id == null ? "" : String(payload.payment_id).trim();
    const parentPaymentId =
      payload.parent_payment_id == null
        ? null
        : String(payload.parent_payment_id).trim();
    const orderId =
      typeof payload.order_id === "string" ? payload.order_id : "";
    const order = parseOrderId(orderId);
    const status = parsePaymentStatus(payload.payment_status);
    const invoiceId =
      payload.invoice_id == null ? null : String(payload.invoice_id).trim();
    const priceCurrency =
      typeof payload.price_currency === "string"
        ? payload.price_currency.toLowerCase()
        : null;
    const payCurrency =
      typeof payload.pay_currency === "string"
        ? payload.pay_currency.toLowerCase()
        : null;
    const receivedAmount = parseDecimalMicros(payload.price_amount);

    if (
      !paymentId ||
      paymentId.length > 255 ||
      (parentPaymentId !== null && parentPaymentId.length > 255) ||
      !order ||
      !status
    ) {
      return reply.status(400).send({ error: "Invalid payment payload" });
    }

    if (status === "finished" && parentPaymentId === null) {
      // NOWPayments can mark an underpaid deposit as finished by merchant setting.
      // Require the actual amount to meet the quoted crypto amount, without floats.
      const actuallyPaid = parseExactDecimal(payload.actually_paid);
      const payAmount = parseExactDecimal(payload.pay_amount);
      if (
        !actuallyPaid ||
        actuallyPaid.coefficient <= 0n ||
        !payAmount ||
        payAmount.coefficient <= 0n ||
        !decimalIsAtLeast(actuallyPaid, payAmount)
      ) {
        return reply.status(400).send({
          error: "Finished payment amount does not meet the quoted pay_amount",
        });
      }
    }

    const outcome = await db.transaction<WebhookOutcome>(async (tx) => {
      // Serialize all payment transitions for an organization, including different invoices.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${order.orgId})::bigint)`,
      );

      const [attempt] = await tx
        .select()
        .from(subscriptionPaymentAttempts)
        .where(
          and(
            eq(subscriptionPaymentAttempts.provider, "nowpayments"),
            eq(subscriptionPaymentAttempts.providerOrderId, orderId),
          ),
        )
        .limit(1);
      if (!attempt) {
        return { error: "Subscription payment not found", statusCode: 404 };
      }
      if (
        attempt.orgId.toLowerCase() !== order.orgId ||
        attempt.tier !== order.tier
      ) {
        return { error: "Subscription payment not found", statusCode: 404 };
      }

      const expectedAmount = parseDecimalMicros(attempt.amount);
      if (
        !priceCurrency ||
        priceCurrency !== attempt.currency?.toLowerCase() ||
        !payCurrency ||
        payCurrency !== attempt.payCurrency?.toLowerCase() ||
        receivedAmount === null ||
        expectedAmount === null ||
        receivedAmount !== expectedAmount
      ) {
        return {
          error: "Payment currency or amount does not match the order",
          statusCode: 400,
        };
      }
      if (
        invoiceId &&
        attempt.providerInvoiceId &&
        invoiceId !== attempt.providerInvoiceId
      ) {
        return { error: "Invoice does not match the order", statusCode: 400 };
      }

      const [existingPayment] = await tx
        .select()
        .from(subscriptionPaymentAttemptPayments)
        .where(
          and(
            eq(subscriptionPaymentAttemptPayments.provider, "nowpayments"),
            eq(subscriptionPaymentAttemptPayments.providerPaymentId, paymentId),
          ),
        )
        .limit(1);
      if (existingPayment && existingPayment.attemptId !== attempt.id) {
        return {
          error: "Payment ID is already linked to another order",
          statusCode: 409,
        };
      }

      const paymentStatus = mergePaymentStatus(existingPayment?.status, status);
      const now = new Date();
      const [sub] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.orgId, attempt.orgId))
        .limit(1);
      // Historical successful IPNs stored payload.payment_id on the subscription.
      // For backfilled attempts, match that exact ID; order/invoice matches cannot
      // distinguish multiple payments associated with the same invoice.
      const isRefundOfPeriodSource =
        status === "refunded" &&
        sub?.periodSourceAttemptId === attempt.id &&
        (attempt.providerPaymentId != null
          ? attempt.providerPaymentId === paymentId
          : sub.providerPaymentId === paymentId);
      const preserveFinishedAttempt =
        status === "refunded" &&
        attempt.status === "finished" &&
        !isRefundOfPeriodSource;
      const nextAttemptStatus = preserveFinishedAttempt
        ? "finished"
        : status === "finished" &&
            parentPaymentId !== null &&
            attempt.status !== "finished" &&
            attempt.status !== "refunded"
          ? "partially_paid"
          : mergePaymentStatus(attempt.status, status);
      const activatesAttempt =
        status === "finished" &&
        parentPaymentId === null &&
        paymentStatus === "finished" &&
        attempt.status !== "finished" &&
        attempt.status !== "refunded";

      if (existingPayment) {
        await tx
          .update(subscriptionPaymentAttemptPayments)
          .set({
            parentPaymentId:
              parentPaymentId ?? existingPayment.parentPaymentId ?? null,
            status: paymentStatus,
            updatedAt: now,
          })
          .where(eq(subscriptionPaymentAttemptPayments.id, existingPayment.id));
      } else {
        const [insertedPayment] = await tx
          .insert(subscriptionPaymentAttemptPayments)
          .values({
            attemptId: attempt.id,
            provider: "nowpayments",
            providerPaymentId: paymentId,
            parentPaymentId,
            status: paymentStatus,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing()
          .returning();

        if (!insertedPayment) {
          const [paymentOwner] = await tx
            .select()
            .from(subscriptionPaymentAttemptPayments)
            .where(
              and(
                eq(subscriptionPaymentAttemptPayments.provider, "nowpayments"),
                eq(
                  subscriptionPaymentAttemptPayments.providerPaymentId,
                  paymentId,
                ),
              ),
            )
            .limit(1);
          if (!paymentOwner || paymentOwner.attemptId !== attempt.id) {
            return {
              error: "Payment ID is already linked to another order",
              statusCode: 409,
            };
          }
          await tx
            .update(subscriptionPaymentAttemptPayments)
            .set({ status: paymentStatus, updatedAt: now })
            .where(eq(subscriptionPaymentAttemptPayments.id, paymentOwner.id));
        }
      }

      const attemptUpdate: Record<string, unknown> = {};
      if (nextAttemptStatus !== attempt.status) {
        attemptUpdate.status = nextAttemptStatus;
      }
      if (activatesAttempt && !attempt.providerPaymentId) {
        // The payment ID that first completed the invoice is the period activator.
        attemptUpdate.providerPaymentId = paymentId;
      }
      if (!attempt.providerInvoiceId && invoiceId) {
        attemptUpdate.providerInvoiceId = invoiceId;
      }
      if (Object.keys(attemptUpdate).length > 0) {
        attemptUpdate.updatedAt = now;
        await tx
          .update(subscriptionPaymentAttempts)
          .set(attemptUpdate)
          .where(eq(subscriptionPaymentAttempts.id, attempt.id));
      }

      if (activatesAttempt) {
        const oldPeriodEnd = sub?.currentPeriodEnd ?? null;
        const periodBase =
          oldPeriodEnd && oldPeriodEnd.getTime() > now.getTime()
            ? oldPeriodEnd
            : now;
        const newPeriodEnd = new Date(periodBase.getTime() + PERIOD_MS);
        const subscriptionValues = {
          tier: attempt.tier,
          provider: "nowpayments",
          providerPaymentId: paymentId,
          providerOrderId: attempt.providerOrderId,
          currency: attempt.currency,
          amount: attempt.amount,
          status: "active",
          currentPeriodEnd: newPeriodEnd,
          periodSourceAttemptId: attempt.id,
          updatedAt: now,
        };

        if (sub) {
          await tx
            .update(subscriptions)
            .set(subscriptionValues)
            .where(
              and(
                eq(subscriptions.id, sub.id),
                eq(subscriptions.orgId, attempt.orgId),
              ),
            );
        } else {
          await tx.insert(subscriptions).values({
            orgId: attempt.orgId,
            ...subscriptionValues,
            createdAt: now,
          });
        }
      } else if (isRefundOfPeriodSource && sub) {
        const alreadyRevoked =
          sub.tier === "free" &&
          sub.status === "refunded" &&
          sub.currentPeriodEnd !== null &&
          sub.currentPeriodEnd.getTime() <= now.getTime();
        if (!alreadyRevoked) {
          await tx
            .update(subscriptions)
            .set({
              tier: "free",
              status: "refunded",
              currentPeriodEnd: now,
              updatedAt: now,
            })
            .where(
              and(
                eq(subscriptions.id, sub.id),
                eq(subscriptions.orgId, attempt.orgId),
                eq(subscriptions.periodSourceAttemptId, attempt.id),
              ),
            );
        }
      }

      return { received: true };
    });

    if ("error" in outcome) {
      return reply.status(outcome.statusCode).send({ error: outcome.error });
    }
    return outcome;
  });

  // Isolate the raw-body parser to this webhook subtree; NOWPayments and the
  // rest of the API continue using Fastify's normal JSON parser.
  await fastify.register(async (coinPaymentsWebhookScope) => {
    coinPaymentsWebhookScope.removeContentTypeParser("application/json");
    coinPaymentsWebhookScope.addContentTypeParser(
      "application/json",
      { parseAs: "buffer" },
      (_request, body, done) => done(null, body),
    );

    coinPaymentsWebhookScope.post(
      "/webhooks/coinpayments",
      async (request, reply) => {
        const rawBody = request.body;
        if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
          return reply.status(400).send({ error: "Invalid invoice payload" });
        }

        let config: ReturnType<typeof getCoinPaymentsConfig>;
        try {
          config = getCoinPaymentsConfig();
        } catch (error) {
          request.log.error(
            { error: error instanceof Error ? error.message : "unknown" },
            "CoinPayments webhook configuration is unavailable",
          );
          return reply
            .status(503)
            .send({ error: "CoinPayments webhook is not configured" });
        }

        if (
          !verifyCoinPaymentsWebhook({
            rawBody,
            headers: request.headers,
            method: request.method,
            // Use the configured canonical public URL, not proxy headers which
            // a caller could supply, when reconstructing the signed message.
            url: config.webhookUrl,
            clientId: config.clientId,
            clientSecret: config.clientSecret,
          })
        ) {
          return reply.status(401).send({ error: "Invalid webhook signature" });
        }

        let payload: Record<string, unknown>;
        try {
          const parsed: unknown = JSON.parse(rawBody.toString("utf8"));
          if (
            parsed === null ||
            typeof parsed !== "object" ||
            Array.isArray(parsed)
          ) {
            throw new Error("not-an-object");
          }
          payload = parsed as Record<string, unknown>;
        } catch {
          return reply.status(400).send({ error: "Invalid invoice payload" });
        }

        const eventType =
          typeof payload.type === "string"
            ? payload.type.trim().toLowerCase()
            : "";
        const eventStatuses: Record<string, PaymentStatus> = {
          invoicecreated: "waiting",
          invoicepending: "confirming",
          invoicepaid: "confirmed",
          invoicecompleted: "finished",
          invoicecancelled: "failed",
          invoicetimedout: "expired",
        };
        const eventInvoiceStates: Record<string, string> = {
          invoicecreated: "unpaid",
          invoicepending: "pending",
          invoicepaid: "paid",
          invoicecompleted: "completed",
          invoicecancelled: "cancelled",
          invoicetimedout: "timedout",
        };
        const status = eventStatuses[eventType];
        const invoiceValue = payload.invoice;
        if (
          !status ||
          invoiceValue === null ||
          typeof invoiceValue !== "object" ||
          Array.isArray(invoiceValue)
        ) {
          // Ignore unrelated signed notification types without fulfilling them.
          return status
            ? reply.status(400).send({ error: "Invalid invoice payload" })
            : { received: true };
        }

        const invoice = invoiceValue as Record<string, unknown>;
        const invoiceState =
          typeof invoice.state === "string"
            ? invoice.state.trim().toLowerCase()
            : "";
        if (invoiceState !== eventInvoiceStates[eventType]) {
          return reply
            .status(400)
            .send({ error: "Invoice state does not match webhook event" });
        }
        const invoiceId =
          typeof invoice.id === "string" || typeof invoice.id === "number"
            ? String(invoice.id).trim()
            : "";
        if (!invoiceId || invoiceId.length > 255) {
          return reply.status(400).send({ error: "Invalid invoice payload" });
        }

        const outcome = await db.transaction<WebhookOutcome>(async (tx) => {
          const findAttempt = () =>
            tx
              .select()
              .from(subscriptionPaymentAttempts)
              .where(
                and(
                  eq(subscriptionPaymentAttempts.provider, "coinpayments"),
                  eq(subscriptionPaymentAttempts.providerInvoiceId, invoiceId),
                ),
              )
              .limit(1);

          const [initialAttempt] = await findAttempt();
          if (!initialAttempt) {
            return { error: "Subscription invoice not found", statusCode: 404 };
          }
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext(${initialAttempt.orgId})::bigint)`,
          );
          const [attempt] = await findAttempt();
          if (!attempt || attempt.orgId !== initialAttempt.orgId) {
            return { error: "Subscription invoice not found", statusCode: 404 };
          }

          let expectedPayCurrency: ReturnType<typeof getCoinPaymentsCurrencyId>;
          try {
            expectedPayCurrency = getCoinPaymentsCurrencyId(
              config.mode,
              attempt.payCurrency,
            );
          } catch {
            return {
              error: "Invoice payment currency does not match the configured mode",
              statusCode: 400,
            };
          }

          if (status === "finished") {
            const amountValue = invoice.amount;
            const amount =
              amountValue &&
              typeof amountValue === "object" &&
              !Array.isArray(amountValue)
                ? (amountValue as Record<string, unknown>)
                : null;
            const receivedAmount = parseDecimalMicros(amount?.total);
            const expectedAmount = parseDecimalMicros(attempt.amount);
            if (
              !amount ||
              receivedAmount === null ||
              expectedAmount === null ||
              receivedAmount !== expectedAmount ||
              String(amount.currencyId) !== COINPAYMENTS_USD_CURRENCY_ID ||
              !hasCoinPaymentsCurrency(invoice, expectedPayCurrency, "completed") ||
              !hasSufficientCoinPaymentsConfirmedAmount(
                invoice,
                expectedPayCurrency,
              )
            ) {
              return {
                error: "Completed invoice amount or payment network does not match the order",
                statusCode: 400,
              };
            }
          }

          const [existingPayment] = await tx
            .select()
            .from(subscriptionPaymentAttemptPayments)
            .where(
              and(
                eq(subscriptionPaymentAttemptPayments.provider, "coinpayments"),
                eq(subscriptionPaymentAttemptPayments.providerPaymentId, invoiceId),
              ),
            )
            .limit(1);
          if (existingPayment && existingPayment.attemptId !== attempt.id) {
            return {
              error: "Invoice ID is already linked to another order",
              statusCode: 409,
            };
          }

          const nextAttemptStatus = mergePaymentStatus(attempt.status, status);
          const now = new Date();
          const [sub] = await tx
            .select()
            .from(subscriptions)
            .where(eq(subscriptions.orgId, attempt.orgId))
            .limit(1);
          const activatesAttempt =
            status === "finished" &&
            nextAttemptStatus === "finished" &&
            attempt.status !== "finished" &&
            attempt.status !== "refunded";

          if (status === "finished") {
            if (existingPayment) {
              await tx
                .update(subscriptionPaymentAttemptPayments)
                .set({ status: "finished", updatedAt: now })
                .where(
                  eq(subscriptionPaymentAttemptPayments.id, existingPayment.id),
                );
            } else {
              const [insertedPayment] = await tx
                .insert(subscriptionPaymentAttemptPayments)
                .values({
                  attemptId: attempt.id,
                  provider: "coinpayments",
                  providerPaymentId: invoiceId,
                  parentPaymentId: null,
                  status: "finished",
                  createdAt: now,
                  updatedAt: now,
                })
                .onConflictDoNothing()
                .returning();
              if (!insertedPayment) {
                const [paymentOwner] = await tx
                  .select()
                  .from(subscriptionPaymentAttemptPayments)
                  .where(
                    and(
                      eq(subscriptionPaymentAttemptPayments.provider, "coinpayments"),
                      eq(
                        subscriptionPaymentAttemptPayments.providerPaymentId,
                        invoiceId,
                      ),
                    ),
                  )
                  .limit(1);
                if (!paymentOwner || paymentOwner.attemptId !== attempt.id) {
                  return {
                    error: "Invoice ID is already linked to another order",
                    statusCode: 409,
                  };
                }
                await tx
                  .update(subscriptionPaymentAttemptPayments)
                  .set({ status: "finished", updatedAt: now })
                  .where(
                    eq(
                      subscriptionPaymentAttemptPayments.id,
                      paymentOwner.id,
                    ),
                  );
              }
            }
          }

          const attemptUpdate: Record<string, unknown> = {};
          if (nextAttemptStatus !== attempt.status) {
            attemptUpdate.status = nextAttemptStatus;
          }
          if (status === "finished" && !attempt.providerPaymentId) {
            attemptUpdate.providerPaymentId = invoiceId;
          }
          if (Object.keys(attemptUpdate).length > 0) {
            attemptUpdate.updatedAt = now;
            await tx
              .update(subscriptionPaymentAttempts)
              .set(attemptUpdate)
              .where(eq(subscriptionPaymentAttempts.id, attempt.id));
          }

          if (activatesAttempt) {
            const oldPeriodEnd = sub?.currentPeriodEnd ?? null;
            const periodBase =
              oldPeriodEnd && oldPeriodEnd.getTime() > now.getTime()
                ? oldPeriodEnd
                : now;
            const subscriptionValues = {
              tier: attempt.tier,
              provider: "coinpayments",
              providerPaymentId: invoiceId,
              providerOrderId: attempt.providerOrderId,
              currency: attempt.currency,
              amount: attempt.amount,
              status: "active",
              currentPeriodEnd: new Date(periodBase.getTime() + PERIOD_MS),
              periodSourceAttemptId: attempt.id,
              updatedAt: now,
            };
            if (sub) {
              await tx
                .update(subscriptions)
                .set(subscriptionValues)
                .where(
                  and(
                    eq(subscriptions.id, sub.id),
                    eq(subscriptions.orgId, attempt.orgId),
                  ),
                );
            } else {
              await tx.insert(subscriptions).values({
                orgId: attempt.orgId,
                ...subscriptionValues,
                createdAt: now,
              });
            }
          }

          return { received: true };
        });

        if ("error" in outcome) {
          return reply.status(outcome.statusCode).send({ error: outcome.error });
        }
        return outcome;
      },
    );
  });
}
