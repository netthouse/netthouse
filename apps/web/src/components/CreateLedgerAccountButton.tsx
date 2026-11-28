"use client";

import { useAuth } from "@clerk/nextjs";
import { useRouter } from "next/navigation";
import { useState } from "react";

type Labels = {
  newAccount: string;
  name: string;
  namePlaceholder: string;
  currency: string;
  currencyPlaceholder: string;
  create: string;
  creating: string;
  cancel: string;
  createError: string;
};

export default function CreateLedgerAccountButton({
  apiUrl,
  orgId,
  labels,
}: {
  apiUrl: string;
  orgId: string;
  labels: Labels;
}) {
  const { getToken } = useAuth();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("USDC");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const token = await getToken();
      if (!token) throw new Error(labels.createError);
      const response = await fetch(`${apiUrl.replace(/\/$/, "")}/accounts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ orgId, name: name.trim(), currency: currency.trim().toUpperCase() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? labels.createError);
      setName("");
      setCurrency("USDC");
      setOpen(false);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : labels.createError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="w-full sm:w-auto">
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-700 sm:w-auto"
        >
          + {labels.newAccount}
        </button>
      ) : (
        <form onSubmit={submit} className="w-full space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:min-w-[340px]">
          <label className="block text-sm font-medium text-slate-700">
            {labels.name}
            <input
              required
              minLength={1}
              maxLength={200}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={labels.namePlaceholder}
              className="mt-1 min-h-11 w-full rounded-md border border-slate-300 px-3 font-normal"
            />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            {labels.currency}
            <input
              required
              minLength={1}
              maxLength={10}
              pattern="[A-Za-z0-9]{1,10}"
              value={currency}
              onChange={(event) => setCurrency(event.target.value)}
              placeholder={labels.currencyPlaceholder}
              className="mt-1 min-h-11 w-full rounded-md border border-slate-300 px-3 font-normal uppercase"
            />
          </label>
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => { setOpen(false); setError(""); }}
              className="min-h-11 rounded-md border border-slate-300 px-4 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {labels.cancel}
            </button>
            <button
              type="submit"
              disabled={busy}
              className="min-h-11 rounded-md bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {busy ? labels.creating : labels.create}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
