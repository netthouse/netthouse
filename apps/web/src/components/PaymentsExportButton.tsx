"use client";

import { useAuth } from "@clerk/nextjs";
import { useState } from "react";

export default function PaymentsExportButton({
  apiUrl,
  orgId,
  network,
  from,
  to,
  locale,
}: {
  apiUrl: string;
  orgId: string;
  network: string;
  from: string;
  to: string;
  locale: string;
}) {
  const { getToken } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function download() {
    setBusy(true);
    setError("");
    try {
      const token = await getToken();
      if (!token) throw new Error(locale === "ru" ? "Сессия Clerk недоступна" : "Clerk session is unavailable");
      const params = new URLSearchParams({ orgId, from, to });
      if (network) params.set("network", network);
      const url = `${apiUrl.replace(/\/$/, "")}/payments/export.csv?${params.toString()}`;
      const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error ?? `HTTP ${response.status}`);
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = "netthouse-x402-payments.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : (locale === "ru" ? "Не удалось скачать CSV" : "CSV download failed"));
    } finally {
      setBusy(false);
    }
  }

  const label = locale === "ru" ? "Скачать CSV" : "Export CSV";
  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={download}
        disabled={busy}
        className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
      >
        {busy ? (locale === "ru" ? "Готовим файл…" : "Preparing…") : label}
      </button>
      {error && <p role="alert" className="max-w-xs text-xs text-red-600">{error}</p>}
    </div>
  );
}
