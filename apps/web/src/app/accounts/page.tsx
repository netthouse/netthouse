import { cookies } from "next/headers";
import { auth } from "@clerk/nextjs/server";
import { getDictionary } from "@/i18n/dictionaries";
import { apiFetch } from "@/lib/api";
import { getCurrentOrg } from "@/lib/org";
import CopyButton from "@/components/CopyButton";
import CreateLedgerAccountButton from "@/components/CreateLedgerAccountButton";
import { decimalToMicros, formatDecimal, microsToDecimal } from "@/lib/decimal";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

type Account = {
  id: string;
  orgId: string;
  name: string | null;
  agentId: string | null;
  agentName: string | null;
  currency: string;
  balance: string;
  createdAt: string;
};

export default async function AccountsPage() {
  const { userId, getToken } = await auth();
  const cookieStore = await cookies();
  const locale = cookieStore.get("locale")?.value ?? "en";
  const t = getDictionary(locale);
  if (!userId) return <div className="p-4 text-slate-500 sm:p-8">{t.common.notSignedIn}</div>;

  const currentOrg = await getCurrentOrg();
  if (!currentOrg) {
    return <div className="mx-auto w-full max-w-6xl p-4 text-slate-500 sm:p-8">{t.pages.accounts.noOrg}</div>;
  }

  const token = await getToken();
  if (!token) return <div className="mx-auto w-full max-w-6xl p-4 text-red-700 sm:p-8">{t.pages.accounts.loadError}</div>;

  let accounts: Account[];
  try {
    const data = await apiFetch<{ accounts: Account[] }>(
      userId,
      `/accounts?orgId=${encodeURIComponent(currentOrg.id)}`,
      {},
      token
    );
    accounts = data.accounts;
    for (const account of accounts) decimalToMicros(account.balance);
  } catch {
    return <div role="alert" className="mx-auto w-full max-w-6xl p-4 text-red-700 sm:p-8">{t.pages.accounts.loadError}</div>;
  }

  const L = t.pages.accounts;
  const totals = new Map<string, bigint>();
  for (const account of accounts) {
    totals.set(account.currency, (totals.get(account.currency) ?? 0n) + decimalToMicros(account.balance));
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6 lg:p-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">{L.title}</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">{currentOrg.name} · {L.subtitle}</p>
        </div>
        <CreateLedgerAccountButton apiUrl={API_URL} orgId={currentOrg.id} labels={L} />
      </header>

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{L.accountCount}</p>
          <p className="mt-2 text-3xl font-bold">{accounts.length}</p>
        </article>
        {Array.from(totals.entries()).map(([currency, balance]) => (
          <article key={currency} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{L.balancesByCurrency} · {currency}</p>
            <p className="mt-2 break-all text-2xl font-bold">{formatDecimal(microsToDecimal(balance), locale)} <span className="text-sm font-medium text-slate-500">{currency}</span></p>
          </article>
        ))}
      </section>

      {!accounts.length ? (
        <section className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center shadow-sm sm:p-10">
          <h2 className="text-lg font-semibold text-slate-900">{L.emptyTitle}</h2>
          <p className="mx-auto mt-2 max-w-2xl text-sm leading-6 text-slate-600">{L.emptyDescription}</p>
        </section>
      ) : (
        <section aria-label={L.title} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {accounts.map((account) => (
            <article key={account.id} className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
              <div className="flex min-w-0 items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="break-words text-base font-semibold text-slate-900">{account.name || `${account.currency} ${L.organizationAccount}`}</h2>
                  <p className="mt-1 text-xs text-slate-500">{account.agentName || L.organizationAccount}</p>
                </div>
                <span className="shrink-0 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-semibold uppercase text-blue-800">{account.currency}</span>
              </div>
              <p className="mt-5 text-xs font-medium uppercase tracking-wide text-slate-500">{L.balance}</p>
              <p className="mt-1 break-all text-2xl font-bold text-slate-900">{formatDecimal(account.balance, locale)} <span className="text-sm font-medium text-slate-500">{account.currency}</span></p>
              <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
                <div className="min-w-0">
                  <p className="text-xs text-slate-500">{L.accountId}</p>
                  <p className="truncate font-mono text-xs text-slate-500" title={account.id}>{account.id.slice(0, 8)}…{account.id.slice(-6)}</p>
                </div>
                <CopyButton value={account.id} locale={locale} />
              </div>
              <p className="mt-3 text-xs text-slate-400">{L.created} {new Date(account.createdAt).toLocaleDateString(locale)}</p>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
