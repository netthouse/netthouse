import { cookies } from "next/headers";
import { auth } from "@clerk/nextjs/server";
import { getDictionary } from "@/i18n/dictionaries";
import { getCurrentOrg } from "@/lib/org";
import CopyButton from "@/components/CopyButton";
import BaseReconcileButton from "@/components/BaseReconcileButton";
import PaymentsExportButton from "@/components/PaymentsExportButton";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

type PaymentRow = {
  id: string;
  tx_hash: string;
  from_address: string;
  to_address: string;
  amount: string;
  fee_amount: string | null;
  seller_amount: string | null;
  commission_paid: boolean | null;
  commission_paid_tx_hash: string | null;
  resource: string;
  description: string | null;
  network: string;
  created_at: string;
};

type EventRow = {
  id: string;
  attempt_id: string;
  request_id: string | null;
  event_type: string;
  severity: string;
  network: string;
  resource: string;
  http_method: string;
  amount_raw: string | null;
  payer_address: string | null;
  tx_hash: string | null;
  http_status: number | null;
  safe_error_code: string | null;
  created_at: string;
};

type Summary = {
  range: { from: string; to: string };
  byNetwork: Array<{
    network: string;
    count: number;
    grossRaw: string;
    feeAccruedRaw: string;
    estimatedSellerNetRaw: string;
  }>;
  events: {
    challenges: number;
    settlementFailures: number;
    resourceFailures: number;
    recordingFailures: number;
  };
};

function formatUsdc(rawValue: string | null | undefined): string {
  if (!rawValue) return "0.000000";
  const integerRaw = rawValue.includes(".") ? rawValue.slice(0, rawValue.indexOf(".")) : rawValue;
  const raw = BigInt(integerRaw || "0");
  const scale = 1_000_000n;
  const whole = raw / scale;
  const fraction = (raw % scale).toString().padStart(6, "0");
  return `${whole}.${fraction}`;
}

function explorerUrl(network: string, tx: string): string | null {
  if (network === "base") return `https://basescan.org/tx/${tx}`;
  if (network === "base-sepolia") return `https://sepolia.basescan.org/tx/${tx}`;
  return null;
}

async function safeFetchJson<T>(url: string, headers: Record<string, string>): Promise<T | null> {
  try {
    const response = await fetch(url, { cache: "no-store", headers });
    if (!response.ok) return null;
    return await response.json() as T;
  } catch {
    return null;
  }
}

function eventLabel(type: string, locale: string): string {
  const ru: Record<string, string> = {
    "x402.challenge_issued": "Выданы требования оплаты (402)",
    "x402.payload_received": "Получен платёжный payload",
    "x402.payload_invalid": "Некорректный payload",
    "x402.verification_failed": "Проверка платежа не пройдена",
    "x402.verified": "Проверка пройдена",
    "x402.settlement_started": "Начат settlement",
    "x402.settlement_failed": "Settlement не выполнен",
    "x402.settled": "Платёж рассчитан",
    "x402.recording_failed": "Требуется сверка записи",
    "x402.resource_delivered": "Ресурс выдан",
    "x402.resource_failed_after_payment": "Ошибка ресурса после оплаты",
    "x402.reconciliation_verified": "Транзакция подтверждена в Base",
    "x402.reconciliation_mismatch": "Расхождение при сверке Base",
    "x402.reconciliation_unavailable": "Base RPC недоступен",
  };
  const en: Record<string, string> = {
    "x402.challenge_issued": "Payment requirements issued (402)",
    "x402.payload_received": "Payment payload received",
    "x402.payload_invalid": "Invalid payload",
    "x402.verification_failed": "Payment verification failed",
    "x402.verified": "Payment verified",
    "x402.settlement_started": "Settlement started",
    "x402.settlement_failed": "Settlement failed",
    "x402.settled": "Payment settled",
    "x402.recording_failed": "Payment record needs reconciliation",
    "x402.resource_delivered": "Resource delivered",
    "x402.resource_failed_after_payment": "Resource failed after payment",
    "x402.reconciliation_verified": "Transaction verified on Base",
    "x402.reconciliation_mismatch": "Base reconciliation mismatch",
    "x402.reconciliation_unavailable": "Base RPC unavailable",
  };
  return (locale === "ru" ? ru : en)[type] ?? type;
}

function amountLabel(raw: string, network: string) {
  return `${formatUsdc(raw)} USDC · ${network}`;
}

export default async function PaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{ network?: string }>;
}) {
  const params = await searchParams;
  const selectedNetwork = params.network === "base" || params.network === "base-sepolia" ? params.network : "";
  const { userId, getToken } = await auth();
  const cookieStore = await cookies();
  const locale = cookieStore.get("locale")?.value ?? "en";
  const t = getDictionary(locale);
  const tp = t.pages.payments;

  if (!userId) return <div className="p-4 text-slate-500 sm:p-8">{t.common.notSignedIn}</div>;

  const currentOrg = await getCurrentOrg();
  const orgId = currentOrg?.id;
  if (!orgId) {
    return <div className="mx-auto w-full max-w-6xl p-4 text-slate-500 sm:p-8">{tp.noOrg}</div>;
  }

  const token = await getToken();
  if (!token) return <div className="mx-auto w-full max-w-6xl p-4 text-slate-500 sm:p-8">{tp.loadError}</div>;

  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const until = new Date().toISOString();
  const query = new URLSearchParams({ orgId, limit: "50", from: since, to: until });
  if (selectedNetwork) query.set("network", selectedNetwork);
  const apiQuery = query.toString();
  const eventQuery = new URLSearchParams({ orgId, limit: "50", from: since, to: until });
  if (selectedNetwork) eventQuery.set("network", selectedNetwork);
  const summaryQuery = new URLSearchParams({ orgId, from: since, to: until });
  if (selectedNetwork) summaryQuery.set("network", selectedNetwork);

  const headers = { Authorization: `Bearer ${token}` };
  const [paymentsData, eventsData, summary] = await Promise.all([
    safeFetchJson<{ payments: PaymentRow[] }>(`${API_URL}/payments?${apiQuery}`, headers),
    safeFetchJson<{ events: EventRow[] }>(`${API_URL}/payments/events?${eventQuery}`, headers),
    safeFetchJson<Summary>(`${API_URL}/payments/summary?${summaryQuery}`, headers),
  ]);

  const loaded = paymentsData !== null && eventsData !== null && summary !== null;
  const payments = paymentsData?.payments ?? [];
  const events = eventsData?.events ?? [];
  const networkLabel = (network: string) => network === "base" ? "Base" : network === "base-sepolia" ? "Base Sepolia" : network;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6 p-4 sm:p-6 lg:p-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">{tp.title}</h1>
          <p className="mt-1 text-sm text-slate-500">
            {locale === "ru" ? "Платежи, события и сверка за последние 30 дней" : "Payments, events and reconciliation for the last 30 days"}
          </p>
        </div>
        <PaymentsExportButton apiUrl={API_URL} orgId={orgId} network={selectedNetwork} from={since} to={until} locale={locale} />
      </header>

      <form method="get" className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-end">
        <label className="flex-1 text-sm font-medium text-slate-700">
          {locale === "ru" ? "Сеть" : "Network"}
          <select name="network" defaultValue={selectedNetwork} className="mt-1 min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 font-normal">
            <option value="">{locale === "ru" ? "Все сети" : "All networks"}</option>
            <option value="base">Base</option>
            <option value="base-sepolia">Base Sepolia</option>
          </select>
        </label>
        <button className="min-h-11 rounded-md bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-700" type="submit">
          {locale === "ru" ? "Применить" : "Apply filters"}
        </button>
      </form>

      {!loaded && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {locale === "ru" ? "Не удалось загрузить часть данных операционного центра. Обновите страницу; пустой результат не означает отсутствие платежей." : "Some operations-center data failed to load. Refresh the page; an empty result does not mean there were no payments."}
        </div>
      )}

      <section aria-label={locale === "ru" ? "Аналитика за 30 дней" : "30-day analytics"} className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <article className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{locale === "ru" ? "Успешные платежи" : "Settled payments"}</p>
          <p className="mt-2 text-2xl font-bold text-slate-900">{summary?.byNetwork.reduce((sum, item) => sum + item.count, 0) ?? "—"}</p>
        </article>
        <article className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{locale === "ru" ? "Выдано 402 требований" : "402 challenges"}</p>
          <p className="mt-2 text-2xl font-bold text-slate-900">{summary?.events.challenges ?? "—"}</p>
        </article>
        <article className="rounded-lg border border-amber-200 bg-amber-50 p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-amber-800">{locale === "ru" ? "Ошибки settlement" : "Settlement failures"}</p>
          <p className="mt-2 text-2xl font-bold text-amber-900">{summary?.events.settlementFailures ?? "—"}</p>
        </article>
        <article className="rounded-lg border border-red-200 bg-red-50 p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-red-800">{locale === "ru" ? "Ошибка ресурса после оплаты" : "Resource failures after payment"}</p>
          <p className="mt-2 text-2xl font-bold text-red-900">{summary?.events.resourceFailures ?? "—"}</p>
        </article>
      </section>

      <section className="space-y-3" aria-label={locale === "ru" ? "Объём и начисленная комиссия по сети" : "Volume and accrued fee by network"}>
        <h2 className="text-lg font-semibold">{locale === "ru" ? "Объём и начисленная комиссия" : "Volume and accrued fee"}</h2>
        {!summary?.byNetwork.length ? (
          <div className="rounded-lg bg-white p-5 text-sm text-slate-500 shadow">{loaded ? (locale === "ru" ? "Нет рассчитанных платежей за выбранный период." : "No settled payments for this period.") : tp.loadError}</div>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {summary.byNetwork.map((item) => (
              <article key={item.network} className="grid grid-cols-1 gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-3">
                <div><p className="text-xs text-slate-500">{locale === "ru" ? "Валовый объём" : "Gross volume"} · {networkLabel(item.network)}</p><p className="mt-1 break-all font-semibold">{formatUsdc(item.grossRaw)} USDC</p></div>
                <div><p className="text-xs text-slate-500">{locale === "ru" ? "Комиссия начислена" : "Fee accrued"}</p><p className="mt-1 break-all font-semibold text-amber-700">{formatUsdc(item.feeAccruedRaw)} USDC</p></div>
                <div><p className="text-xs text-slate-500">{locale === "ru" ? "Расчётный net после комиссии" : "Estimated net after fee"}</p><p className="mt-1 break-all font-semibold text-green-700">{formatUsdc(item.estimatedSellerNetRaw)} USDC</p></div>
              </article>
            ))}
          </div>
        )}
        <p className="text-xs text-slate-500">
          {locale === "ru" ? "Комиссия начисляется отдельно; расчётный net не означает, что комиссия автоматически удержана из on-chain перевода." : "The fee is accrued separately; estimated net does not mean it was automatically deducted from the on-chain transfer."}
        </p>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div><h2 className="text-lg font-semibold">{locale === "ru" ? "Платежи x402" : "x402 payments"}</h2><p className="text-sm text-slate-500">{locale === "ru" ? "Последние 50 записей; сверка только читает данные сети." : "Latest 50 records; reconciliation only reads chain data."}</p></div>
        </div>
        <div className="space-y-3 md:hidden">
          {!payments.length ? <div className="rounded-lg bg-white p-5 text-center text-sm text-slate-500 shadow">{loaded ? tp.empty : tp.loadError}</div> : payments.map((payment) => {
            const url = explorerUrl(payment.network, payment.tx_hash);
            return (
              <article key={payment.id} className="min-w-0 space-y-3 rounded-lg bg-white p-4 shadow">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1">
                    {url ? <a href={url} target="_blank" rel="noopener noreferrer" className="truncate font-mono text-sm text-blue-700 hover:underline" title={payment.tx_hash}>{payment.tx_hash.slice(0, 10)}…{payment.tx_hash.slice(-8)}</a> : <span className="truncate font-mono text-sm">{payment.tx_hash}</span>}
                    <CopyButton value={payment.tx_hash} locale={locale} />
                  </div>
                  <span className="shrink-0 rounded-full bg-green-50 px-2 py-1 text-xs font-semibold text-green-700">{locale === "ru" ? "Расчитан" : "Settled"}</span>
                </div>
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div><p className="text-xs text-slate-500">{tp.amount}</p><p className="break-all font-medium">{amountLabel(payment.amount, networkLabel(payment.network))}</p></div>
                  <div><p className="text-xs text-slate-500">{locale === "ru" ? "Комиссия начислена" : "Fee accrued"}</p><p className="break-all font-medium">{formatUsdc(payment.fee_amount)} USDC</p></div>
                  <div className="col-span-2"><p className="text-xs text-slate-500">{tp.from}</p><div className="flex min-w-0 items-center gap-1"><span className="truncate font-mono text-xs" title={payment.from_address}>{payment.from_address}</span><CopyButton value={payment.from_address} locale={locale} /></div></div>
                  <div className="col-span-2"><p className="text-xs text-slate-500">{tp.resource}</p><p className="break-all font-mono text-xs">{payment.resource}</p></div>
                </div>
                <p className="text-xs text-slate-500">{new Date(payment.created_at).toLocaleString(locale)}</p>
                <BaseReconcileButton apiUrl={API_URL} orgId={orgId} paymentId={payment.id} locale={locale} />
              </article>
            );
          })}
        </div>
        <div className="hidden overflow-x-auto rounded-lg bg-white shadow md:block">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50"><tr>
              <th className="px-4 py-3 text-left">{tp.date}</th><th className="px-4 py-3 text-left">{tp.txHash}</th><th className="px-4 py-3 text-left">{tp.from}</th><th className="px-4 py-3 text-left">{tp.amount}</th><th className="px-4 py-3 text-left">{locale === "ru" ? "Комиссия" : "Fee accrued"}</th><th className="px-4 py-3 text-left">{tp.resource}</th><th className="px-4 py-3 text-left">{locale === "ru" ? "Сверка" : "Reconcile"}</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-200">
              {!payments.length ? <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-500">{loaded ? tp.empty : tp.loadError}</td></tr> : payments.map((payment) => {
                const url = explorerUrl(payment.network, payment.tx_hash);
                return <tr key={payment.id} className="align-top hover:bg-slate-50">
                  <td className="whitespace-nowrap px-4 py-3 text-slate-500">{new Date(payment.created_at).toLocaleString(locale)}</td>
                  <td className="px-4 py-3"><div className="flex items-center gap-1">{url ? <a href={url} target="_blank" rel="noopener noreferrer" className="font-mono text-xs text-blue-700 hover:underline" title={payment.tx_hash}>{payment.tx_hash.slice(0, 10)}…{payment.tx_hash.slice(-8)}</a> : <span className="font-mono text-xs">{payment.tx_hash}</span>}<CopyButton value={payment.tx_hash} locale={locale} /></div><p className="mt-1 text-xs text-slate-400">{networkLabel(payment.network)}</p></td>
                  <td className="px-4 py-3 font-mono text-xs" title={payment.from_address}>{payment.from_address.slice(0, 8)}…{payment.from_address.slice(-6)}</td>
                  <td className="whitespace-nowrap px-4 py-3 font-medium">{formatUsdc(payment.amount)} USDC</td>
                  <td className="whitespace-nowrap px-4 py-3 text-amber-700">{formatUsdc(payment.fee_amount)} USDC<br/><span className="text-xs">{payment.commission_paid ? (locale === "ru" ? "Оплачена отдельно" : "Paid separately") : (locale === "ru" ? "Ожидает оплаты" : "Unpaid")}</span></td>
                  <td className="max-w-xs break-all px-4 py-3 font-mono text-xs">{payment.resource}</td>
                  <td className="px-4 py-3"><BaseReconcileButton apiUrl={API_URL} orgId={orgId} paymentId={payment.id} locale={locale} /></td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3">
        <div><h2 className="text-lg font-semibold">{locale === "ru" ? "Журнал событий x402" : "x402 event journal"}</h2><p className="text-sm text-slate-500">{locale === "ru" ? "402 challenge, проверка, settlement, выдача ресурса и сверка с Base." : "402 challenge, verification, settlement, resource response and Base reconciliation."}</p></div>
        <div className="space-y-2 md:hidden">
          {!events.length ? <div className="rounded-lg bg-white p-5 text-center text-sm text-slate-500 shadow">{loaded ? (locale === "ru" ? "Событий за последние 30 дней нет." : "No events in the last 30 days.") : tp.loadError}</div> : events.map((event) => (
            <article key={event.id} className="min-w-0 rounded-lg bg-white p-4 shadow">
              <div className="flex items-start justify-between gap-3"><p className="font-medium">{eventLabel(event.event_type, locale)}</p><span className={`shrink-0 text-xs font-semibold ${event.severity === "critical" || event.severity === "error" ? "text-red-700" : event.severity === "success" ? "text-green-700" : "text-slate-500"}`}>{event.severity}</span></div>
              <p className="mt-1 break-all font-mono text-xs text-slate-600">{event.http_method} {event.resource}</p>
              <p className="mt-2 text-xs text-slate-500">{new Date(event.created_at).toLocaleString(locale)} · {networkLabel(event.network)}{event.http_status ? ` · HTTP ${event.http_status}` : ""}</p>
              {event.safe_error_code && <p className="mt-1 text-xs text-red-700">{event.safe_error_code}</p>}
              {event.tx_hash && <div className="mt-2 flex items-center gap-1"><span className="truncate font-mono text-xs">{event.tx_hash}</span><CopyButton value={event.tx_hash} locale={locale} /></div>}
            </article>
          ))}
        </div>
        <div className="hidden overflow-x-auto rounded-lg bg-white shadow md:block">
          <table className="min-w-full divide-y divide-slate-200 text-sm"><thead className="bg-slate-50"><tr><th className="px-4 py-3 text-left">{tp.date}</th><th className="px-4 py-3 text-left">{locale === "ru" ? "Событие" : "Event"}</th><th className="px-4 py-3 text-left">{tp.resource}</th><th className="px-4 py-3 text-left">{locale === "ru" ? "Статус" : "Severity"}</th><th className="px-4 py-3 text-left">{locale === "ru" ? "Детали" : "Details"}</th></tr></thead>
            <tbody className="divide-y divide-slate-200">{!events.length ? <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">{loaded ? (locale === "ru" ? "Событий за последние 30 дней нет." : "No events in the last 30 days.") : tp.loadError}</td></tr> : events.map((event) => <tr key={event.id} className="align-top"><td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">{new Date(event.created_at).toLocaleString(locale)}</td><td className="px-4 py-3">{eventLabel(event.event_type, locale)}</td><td className="max-w-sm break-all px-4 py-3 font-mono text-xs">{event.http_method} {event.resource}</td><td className="px-4 py-3"><span className={`rounded-full px-2 py-1 text-xs ${event.severity === "critical" || event.severity === "error" ? "bg-red-50 text-red-700" : event.severity === "success" ? "bg-green-50 text-green-700" : "bg-slate-100 text-slate-700"}`}>{event.severity}</span></td><td className="px-4 py-3 text-xs text-slate-600">{event.safe_error_code ?? "—"}{event.http_status ? ` · HTTP ${event.http_status}` : ""}{event.tx_hash ? <a className="ml-2 text-blue-700 hover:underline" href={explorerUrl(event.network, event.tx_hash) ?? undefined} target="_blank" rel="noopener noreferrer">{event.tx_hash.slice(0, 10)}…</a> : null}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
