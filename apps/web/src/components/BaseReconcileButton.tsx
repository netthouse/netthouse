"use client";

import { useAuth } from "@clerk/nextjs";
import { useRouter } from "next/navigation";
import { useState } from "react";

type ResultState = "idle" | "checking" | "verified" | "mismatch" | "error";

export default function BaseReconcileButton({
  apiUrl,
  orgId,
  paymentId,
  locale,
}: {
  apiUrl: string;
  orgId: string;
  paymentId: string;
  locale: string;
}) {
  const { getToken } = useAuth();
  const router = useRouter();
  const [state, setState] = useState<ResultState>("idle");
  const [message, setMessage] = useState("");

  const labels = locale === "ru"
    ? { check: "Сверить с Base", checking: "Проверяем…", verified: "Транзакция подтверждена в Base", mismatch: "В Base не найдено ожидаемое событие USDC Transfer", error: "Не удалось проверить Base" }
    : { check: "Verify on Base", checking: "Checking…", verified: "Transaction verified on Base", mismatch: "Expected USDC Transfer was not found on Base", error: "Could not verify on Base" };

  async function reconcile() {
    setState("checking");
    setMessage("");
    try {
      const token = await getToken();
      if (!token) throw new Error("Clerk session is unavailable");
      const url = `${apiUrl.replace(/\/$/, "")}/payments/${encodeURIComponent(paymentId)}/reconcile?orgId=${encodeURIComponent(orgId)}`;
      const response = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? labels.error);

      const nextState: ResultState = data.verified ? "verified" : "mismatch";
      setState(nextState);
      setMessage(data.verified ? labels.verified : labels.mismatch);
      router.refresh();
    } catch (error) {
      setState("error");
      setMessage(error instanceof Error ? error.message : labels.error);
    }
  }

  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={reconcile}
        disabled={state === "checking"}
        className="min-h-9 rounded border border-blue-200 px-3 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-60"
      >
        {state === "checking" ? labels.checking : labels.check}
      </button>
      {message && (
        <p className={`mt-1 max-w-56 text-xs ${state === "verified" ? "text-green-700" : "text-amber-700"}`} role="status">
          {message}
        </p>
      )}
    </div>
  );
}
