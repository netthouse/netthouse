import Link from "next/link";
import { cookies } from "next/headers";
import { auth } from "@clerk/nextjs/server";
import { getDictionary } from "@/i18n/dictionaries";
import { getCurrentOrg } from "@/lib/org";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

type Summary = {
  byNetwork: Array<{
    network: string;
    count: number;
    grossRaw: string;
    feeAccruedRaw: string;
    estimatedSellerNetRaw: string;
  }>;
  events: {
    challenges: number;
    failureEvents: number;
    settlementFailures: number;
    resourceFailures: number;
    recordingFailures: number;
  };
};

type Payment = {
  id: string;
  tx_hash: string;
  from_address: string;
  amount: string;
  resource: string;
  network: string;
  created_at: string;
};

type Event = {
  id: string;
  event_type: string;
  severity: string;
  network: string;
  resource: string;
  http_method: string;
  tx_hash: string | null;
  safe_error_code: string | null;
  created_at: string;
};

async function safeFetchJson<T>(url: string, headers: Record<string, string>): Promise<T | null> {
  try {
    const response = await fetch(url, { cache: "no-store", headers });
    if (!response.ok) return null;
    return await response.json() as T;
  } catch {
    return null;
  }
}

function formatUsdc(rawValue: string | null | undefined): string {
  if (!rawValue) return "0.000000";
  const integerRaw = rawValue.includes(".") ? rawValue.slice(0, rawValue.indexOf(".")) : rawValue;
  const raw = BigInt(integerRaw || "0");
  const fraction = (raw % 1_000_000n).toString().padStart(6, "0");
  return `${raw / 1_000_000n}.${fraction}`;
}

function networkName(network: string): string {
  if (network === "base") return "Base";
  if (network === "base-sepolia") return "Base Sepolia";
  return network;
}

function explorerUrl(network: string, hash: string): string | null {
  if (network === "base") return `https://basescan.org/tx/${hash}`;
  if (network === "base-sepolia") return `https://sepolia.basescan.org/tx/${hash}`;
  return null;
}

function eventName(type: string, locale: string): string {
  const labels: Record<string, [string, string]> = {
    "x402.challenge_issued": ["402 challenge issued", "Выдано требование оплаты (402)"],
    "x402.payload_received": ["Payment payload received", "Получен платёжный payload"],
    "x402.payload_invalid": ["Invalid payment payload", "Некорректный платёжный payload"],
    "x402.verification_failed": ["Payment verification failed", "Проверка платежа не пройдена"],
    "x402.verified": ["Payment verified", "Платёж проверен"],
    "x402.settlement_started": ["Settlement started", "Начат settlement"],
    "x402.settlement_failed": ["Settlement failed", "Settlement не выполнен"],
    "x402.settled": ["Payment settled", "Платёж рассчитан"],
    "x402.recording_failed": ["Payment record needs review", "Запись платежа требует сверки"],
    "x402.resource_delivered": ["Paid resource delivered", "Платный ресурс выдан"],
    "x402.resource_failed_after_payment": ["Resource failed after payment", "Ошибка ресурса после оплаты"],
    "x402.reconciliation_verified": ["Base reconciliation verified", "Сверка с Base пройдена"],
    "x402.reconciliation_mismatch": ["Base reconciliation mismatch", "Расхождение при сверке с Base"],
    "x402.reconciliation_unavailable": ["Base RPC unavailable", "Base RPC недоступен"],
  };
  const label = labels[type];
  return label ? label[locale === "ru" ? 1 : 0] : type;
}

export default async function HomePage() {
  const { userId, getToken } = await auth();
  const cookieStore = await cookies();
  const locale = cookieStore.get("locale")?.value ?? "en";
  const t = getDictionary(locale);
  const d = t.pages.dashboard;

  if (!userId) {
    return <div className="mx-auto w-full max-w-6xl p-4 text-slate-500 sm:p-8">{t.common.notSignedIn}</div>;
  }

  const currentOrg = await getCurrentOrg();
  if (!currentOrg) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-4 p-4 sm:p-6 lg:p-8">
        <h1 className="text-2xl font-bold sm:text-3xl">{d.title}</h1>
        <section className="rounded-xl border border-blue-200 bg-blue-50 p-5 sm:p-7">
          <h2 className="text-lg font-semibold text-slate-900">{d.noOrgTitle}</h2>
          <p className="mt-2 max-w-2xl text-sm text-slate-600">{d.noOrgDescription}</p>
          <Link href="/organizations" className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-700">
            {t.pages.organizations.newOrg}
          </Link>
        </section>
      </div>
    );
  }

  const token = await getToken();
  if (!token) {
    return <div className="mx-auto w-full max-w-6xl p-4 text-red-700 sm:p-8">{d.loadError}</div>;
  }

  const now = new Date();
  const from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const to = now.toISOString();
  const summaryQuery = new URLSearchParams({ orgId: currentOrg.id, from, to });
  const listQuery = new URLSearchParams({ orgId: currentOrg.id, from, to, limit: "5" });
  const headers = { Authorization: `Bearer ${token}` };
  const [summary, paymentData, eventData] = await Promise.all([
    safeFetchJson<Summary>(`${API_URL}/payments/summary?${summaryQuery.toString()}`, headers),
    safeFetchJson<{ payments: Payment[] }>(`${API_URL}/payments?${listQuery.toString()}`, headers),
    safeFetchJson<{ events: Event[] }>(`${API_URL}/payments/events?${listQuery.toString()}`, headers),
  ]);

  const loaded = summary !== null && paymentData !== null && eventData !== null;
  const payments = paymentData?.payments ?? [];
  const events = eventData?.events ?? [];
  const settledCount = summary?.byNetwork.reduce((total, item) => total + item.count, 0) ?? null;
  const issueCount = summary?.events.failureEvents ?? null;
  const hasActivity = payments.length > 0 || events.length > 0;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6 p-4 sm:p-6 lg:p-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">{d.title}</h1>
          <p className="mt-1 text-sm text-slate-600">{currentOrg.name} · {d.period}</p>
        </div>
        <Link href="/payments" className="inline-flex min-h-11 items-center rounded-lg bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-700">
          {d.openOperations}
        </Link>
      </header>

      {!loaded && (
        <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          {d.loadError}
        </div>
      )}

      <section aria-label={d.period} className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{d.settledPayments}</p>
          <p className="mt-2 text-3xl font-bold">{settledCount === null ? "—" : settledCount}</p>
        </article>
        <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{d.settledVolume}</p>
          <div className="mt-2 space-y-1">
            {summary?.byNetwork.length ? summary.byNetwork.map((item) => (
              <p key={item.network} className="flex justify-between gap-2 text-sm font-semibold">
                <span className="text-slate-500">{networkName(item.network)}</span>
                <span className="text-right">{formatUsdc(item.grossRaw)} USDC</span>
              </p>
            )) : <p className="text-sm text-slate-500">{summary ? "0.000000 USDC" : "—"}</p>}
          </div>
        </article>
        <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{d.feesAccrued}</p>
          <div className="mt-2 space-y-1">
            {summary?.byNetwork.length ? summary.byNetwork.map((item) => (
              <p key={item.network} className="flex justify-between gap-2 text-sm font-semibold text-amber-700">
                <span className="text-slate-500">{networkName(item.network)}</span>
                <span className="text-right">{formatUsdc(item.feeAccruedRaw)} USDC</span>
              </p>
            )) : <p className="text-sm text-slate-500">{summary ? "0.000000 USDC" : "—"}</p>}
          </div>
        </article>
        <article className="rounded-xl border border-red-200 bg-red-50 p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-red-800">{d.paymentIssues}</p>
          <p className="mt-2 text-3xl font-bold text-red-900">{issueCount === null ? "—" : issueCount}</p>
        </article>
      </section>

      {loaded && !hasActivity && (
        <section className="rounded-xl border border-blue-200 bg-blue-50 p-5 sm:p-7">
          <p className="text-xs font-semibold uppercase tracking-wide text-blue-800">{d.period}</p>
          <h2 className="mt-2 text-xl font-bold text-slate-900">{d.getStartedTitle}</h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">{d.getStartedDescription}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link href="/api-keys" className="inline-flex min-h-11 items-center rounded-lg bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-700">{d.apiKeys}</Link>
            <a href={locale === "ru" ? "https://netthouse.com/ru/docs#quickstart" : "https://netthouse.com/docs#quickstart"} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-100">{locale === "ru" ? "Краткое руководство x402" : "x402 quickstart"}</a>
          </div>
        </section>
      )}

      <section className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <div className="min-w-0 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{d.recentPayments}</h2>
            <Link href="/payments" className="shrink-0 text-sm font-medium text-blue-700 hover:underline">{d.viewAll}</Link>
          </div>
          {!payments.length ? (
            <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-500 shadow-sm">{loaded ? d.noPayments : d.loadError}</div>
          ) : (
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-sm">
              {payments.map((payment) => {
                const link = explorerUrl(payment.network, payment.tx_hash);
                return (
                  <article key={payment.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 p-4">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-sm">
                        {link ? <a href={link} target="_blank" rel="noopener noreferrer" className="text-blue-700 hover:underline">{payment.tx_hash.slice(0, 12)}…{payment.tx_hash.slice(-8)}</a> : payment.tx_hash}
                      </p>
                      <p className="mt-1 truncate text-xs text-slate-500">{payment.resource} · {payment.from_address.slice(0, 8)}…{payment.from_address.slice(-6)}</p>
                      <p className="mt-1 text-xs text-slate-400">{new Date(payment.created_at).toLocaleString(locale)} · {networkName(payment.network)}</p>
                    </div>
                    <p className="shrink-0 font-semibold">{formatUsdc(payment.amount)} USDC</p>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        <div className="min-w-0 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{d.recentEvents}</h2>
            <Link href="/payments" className="shrink-0 text-sm font-medium text-blue-700 hover:underline">{d.viewAll}</Link>
          </div>
          {!events.length ? (
            <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-500 shadow-sm">{loaded ? d.noEvents : d.loadError}</div>
          ) : (
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-sm">
              {events.map((event) => (
                <article key={event.id} className="flex min-w-0 items-start gap-3 p-4">
                  <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${event.severity === "critical" || event.severity === "error" ? "bg-red-500" : event.severity === "success" ? "bg-green-500" : "bg-slate-400"}`} aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{eventName(event.event_type, locale)}</p>
                    <p className="mt-1 break-all text-xs text-slate-500">{event.http_method} {event.resource}</p>
                    <p className="mt-1 text-xs text-slate-400">{new Date(event.created_at).toLocaleString(locale)} · {networkName(event.network)}{event.safe_error_code ? ` · ${event.safe_error_code}` : ""}</p>
                  </div>
                  <span className="shrink-0 text-xs font-medium text-slate-500">{event.severity}</span>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
