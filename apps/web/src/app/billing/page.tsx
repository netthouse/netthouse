import { cookies } from "next/headers";
import { auth } from "@clerk/nextjs/server";
import { getDictionary } from "@/i18n/dictionaries";
import { getCurrentOrg } from "@/lib/org";


const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

const PAYMENT_CURRENCY_LABELS: Record<string, string> = {
  ltct: "LTCT — Litecoin Testnet (test only)",
  usdttrc20: "USDT — TRON (TRC20)",
  usdcbase: "USDC — Base",
  usdc: "USDC — Ethereum",
  usdcmatic: "USDC — Polygon",
  usdcalgo: "USDC — Algorand",
  usdcbsc: "USDC — BNB Smart Chain",
  usdcarb: "USDC — Arbitrum One",
  usdcop: "USDC — Optimism",
  usdcsol: "USDC — Solana",
  usdcarc20: "USDC — Avalanche C-Chain",
};

type BillingData = {
  tier: string;
  commissionPercent: number;
  status: string;
  currentPeriodEnd?: string | null;
  availablePayCurrencies?: string[];
};

export default async function BillingPage() {
  const { userId, getToken } = await auth();
  const cookieStore = await cookies();
  const locale = cookieStore.get("locale")?.value ?? "en";
  const t = getDictionary(locale);

  if (!userId) {
    return <div className="p-4 text-slate-500 sm:p-8">{t.common.notSignedIn}</div>;
  }

    const currentOrg = await getCurrentOrg();

  if (!currentOrg) {
  return <div className="p-4 text-slate-500 sm:p-8">{t.pages.billing.noOrg}</div>;
}

  const orgId = currentOrg.id;
  const token = await getToken();

  const res = await fetch(`${API_URL}/billing/${orgId}`, {
    cache: "no-store",
   headers: {
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
},


  });

  const billing: BillingData = res.ok
    ? await res.json()
    : {
        tier: "free",
        commissionPercent: 10,
        status: "active",
        availablePayCurrencies: [],
      };

  const L = t.pages.billing;

  const isPaidTier = billing.tier === "pro" || billing.tier === "enterprise";
  const periodEnd = billing.currentPeriodEnd
    ? new Date(billing.currentPeriodEnd)
    : null;
  const formattedPeriodEnd =
    periodEnd && Number.isFinite(periodEnd.getTime())
      ? new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", {
          dateStyle: "long",
        }).format(periodEnd)
      : null;
  const billingStatusLabel =
    billing.status === "expired"
      ? L.expired
      : billing.status === "refunded"
        ? L.refunded
        : L.active;

  const daysUntilPeriodEnd = periodEnd
    ? Math.ceil((periodEnd.getTime() - Date.now()) / (24 * 60 * 60 * 1000))
    : null;
  const shouldShowRenewalReminder =
    isPaidTier &&
    billing.status === "active" &&
    daysUntilPeriodEnd !== null &&
    daysUntilPeriodEnd >= 0 &&
    daysUntilPeriodEnd <= 7;


  const plans = [
    { id: "free", name: L.free, price: 0, commission: 10, desc: L.freeDesc },
    { id: "pro", name: L.pro, price: 29, commission: 5, desc: L.proDesc },
    { id: "enterprise", name: L.enterprise, price: 299, commission: 2, desc: L.enterpriseDesc },
  ];

  const planNames: Record<string, string> = { free: L.free, pro: L.pro, enterprise: L.enterprise };

  // Fail closed until the API advertises its mode-specific payment choices.
  const availablePayCurrencies = Array.isArray(billing.availablePayCurrencies)
    ? billing.availablePayCurrencies
        .filter((currency) => typeof currency === "string")
        .map((currency) => currency.trim().toLowerCase())
        .filter((currency) =>
          Object.prototype.hasOwnProperty.call(
            PAYMENT_CURRENCY_LABELS,
            currency,
          ),
        )
    : [];

  const paymentNetworkSelector = (id: string) => (
    <div className="mb-4">
      <label
        htmlFor={id}
        className="mb-1 block text-sm font-medium text-slate-700"
      >
        {L.paymentNetwork}
      </label>
      <select
        id={id}
        name="payCurrency"
        required
        defaultValue=""
        className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
      >
        <option value="" disabled>
          {L.choosePaymentNetwork}
        </option>
        {availablePayCurrencies.map((currency) => (
          <option key={currency} value={currency}>
            {PAYMENT_CURRENCY_LABELS[currency]}
          </option>
        ))}
      </select>
      <p className="mt-2 text-xs leading-5 text-amber-800" role="note">
        {L.paymentNetworkWarning}
      </p>
      {availablePayCurrencies.includes("ltct") && (
        <p className="mt-2 text-xs leading-5 text-blue-800" role="note">
          {L.ltctTestModeWarning}
        </p>
      )}
      {availablePayCurrencies.length === 0 && (
        <p className="mt-2 text-xs text-red-700" role="alert">
          {L.noPaymentNetworks}
        </p>
      )}
    </div>
  );

  return (
    <div className="mx-auto w-full max-w-6xl p-4 sm:p-6 lg:p-8">
      <h1 className="mb-5 text-2xl font-bold sm:mb-6">{L.title}</h1>

      <div className="mb-5 rounded-lg border border-blue-200 bg-blue-50 p-4 sm:mb-6">
        <p className="text-sm">
          {L.currentPlan}: <strong>{planNames[billing.tier] ?? billing.tier}</strong> ({L.commission}: {billing.commissionPercent}%)
        </p>
      </div>

      {(isPaidTier || billing.status === "expired" || billing.status === "refunded") && (
        <div className="mb-5 rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-700 sm:mb-6">
          <p>
            {L.status}: <strong>{billingStatusLabel}</strong>
          </p>
          {formattedPeriodEnd && billing.status !== "refunded" && (
            <p className="mt-1">
              {billing.status === "expired" ? L.periodEnded : L.activeThrough}: {formattedPeriodEnd}
            </p>
          )}
          {shouldShowRenewalReminder && (
            <p
              role="status"
              className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900"
            >
              {L.renewalReminder}
            </p>
          )}
          {isPaidTier && <p className="mt-2 text-slate-600">{L.manualRenewalNotice}</p>}
          {billing.status === "refunded" && (
            <p className="mt-2 text-slate-600">{L.refundedNotice}</p>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:gap-6 md:grid-cols-3">
        {plans.map((plan) => (
          <div
            key={plan.id}
            className={`min-w-0 rounded-lg border-2 bg-white p-4 shadow sm:p-6 ${
              billing.tier === plan.id ? "border-blue-500" : "border-slate-200"
            }`}
          >
            <h3 className="text-xl font-bold mb-2">{plan.name}</h3>
            <p className="text-sm text-slate-500 mb-4">{plan.desc}</p>
            <div className="text-3xl font-bold mb-4">
              ${plan.price}<span className="text-lg text-slate-500">{L.month}</span>
            </div>
            <div className="text-sm text-slate-600 mb-4">
              {L.commission}: <strong>{plan.commission}%</strong>
            </div>
            {billing.tier === plan.id && isPaidTier && billing.status === "active" ? (
              <div>
                <button
                  disabled
                  className="min-h-11 w-full cursor-not-allowed rounded-md bg-slate-100 px-4 py-2 text-slate-500"
                >
                  ✓ {L.activePlan}
                </button>
                <p className="mt-2 text-xs leading-5 text-slate-600" role="status">
                  {L.renewalAvailableAfterPeriod}
                </p>
              </div>
            ) : billing.tier === plan.id && isPaidTier ? (
              <form action={`/api/billing/checkout`} method="POST">
                <input type="hidden" name="orgId" value={orgId} />
                <input type="hidden" name="tier" value={plan.id} />
                {paymentNetworkSelector(`payCurrency-renew-${plan.id}`)}
                <button
                  type="submit"
                  disabled={availablePayCurrencies.length === 0}
                  className="min-h-11 w-full rounded-md bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {L.renew}
                </button>
              </form>
            ) : billing.tier === plan.id ? (
              <button
                disabled
                className="min-h-11 w-full rounded-md bg-slate-100 px-4 py-2 text-slate-500 cursor-not-allowed"
              >
                ✓ {L.currentPlan}
              </button>
            ) : plan.id === "free" ? (
              <button
                disabled
                className="min-h-11 w-full rounded-md bg-slate-100 px-4 py-2 text-slate-500 cursor-not-allowed"
              >
                —
              </button>
            ) : (
              <form action={`/api/billing/checkout`} method="POST">
                <input type="hidden" name="orgId" value={orgId} />
                <input type="hidden" name="tier" value={plan.id} />
                {paymentNetworkSelector(`payCurrency-upgrade-${plan.id}`)}
                <button
                  type="submit"
                  disabled={availablePayCurrencies.length === 0}
                  className="min-h-11 w-full rounded-md bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {L.upgrade}
                </button>
              </form>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
