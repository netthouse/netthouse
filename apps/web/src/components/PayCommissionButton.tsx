"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type EvmWalletProvider = {
  isMetaMask?: boolean;
  request: (args: { method: string; params?: unknown[] }) => Promise<any>;
};

declare global {
  interface Window {
    ethereum?: EvmWalletProvider & { providers?: EvmWalletProvider[] };
  }
}

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4F71b54bdA02913";
const BASE_CHAIN_ID = "0x2105";
const TX_HASH_RE = /^0x[a-fA-F0-9]{64}$/;

function getWalletProvider(): EvmWalletProvider | null {
  if (typeof window === "undefined" || !window.ethereum) return null;
  const injected = window.ethereum;
  const providers = Array.isArray(injected.providers) ? injected.providers : [injected];
  return providers.find((provider) => provider.isMetaMask) ?? (providers.length === 1 ? providers[0] : null);
}

function toUsdcRaw(amount: string): bigint {
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,6}))?$/.exec(amount);
  if (!match) throw new Error("Invalid USDC amount");
  const whole = BigInt(match[1]);
  const fraction = BigInt((match[2] ?? "").padEnd(6, "0"));
  const raw = whole * 1_000_000n + fraction;
  if (raw <= 0n) throw new Error("USDC amount must be positive");
  return raw;
}

export default function PayCommissionButton({
  orgId,
  paymentIds,
  feeAddress,
  amountUsdc,
  sellerAddress,
  label,
  locale,
}: {
  orgId: string;
  paymentIds: string[];
  feeAddress: string;
  amountUsdc: string;
  sellerAddress: string;
  label: string;
  locale: string;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "paying" | "recording" | "needs-recording" | "done" | "error">("idle");
  const [message, setMessage] = useState("");
  const [walletMissing, setWalletMissing] = useState(false);
  const [pendingTxHash, setPendingTxHash] = useState<string | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const storageKey = `netthouse:commission:${orgId}:${sellerAddress.toLowerCase()}`;

  const L = locale === "ru"
    ? {
        paying: "Оплачиваем... Подтвердите транзакцию в MetaMask",
        recording: "Проверяем перевод в Base и записываем результат...",
        done: "Перевод проверен и учтён. Обновляем...",
        pending: "Транзакция уже отправлена, но её учёт не подтверждён. Не отправляйте новый перевод — повторите проверку этой же транзакции.",
        retry: "Повторить проверку транзакции",
        noWallet: "Кошелёк не подключён в этом браузере. Откройте страницу внутри приложения MetaMask.",
        openWallet: "Открыть эту страницу в MetaMask",
        cancelled: "Оплата отменена в кошельке.",
        error: "Ошибка: ",
        txHash: "Хеш отправленной транзакции:",
      }
    : {
        paying: "Paying... Confirm the transaction in MetaMask",
        recording: "Verifying the Base transfer and recording it...",
        done: "Transfer verified and recorded. Refreshing...",
        pending: "The transaction was sent, but recording is not confirmed. Do not send another transfer; retry verification of this same transaction.",
        retry: "Retry transaction verification",
        noWallet: "No wallet is injected into this browser. Open this page inside the MetaMask app.",
        openWallet: "Open this page in MetaMask",
        cancelled: "Payment was cancelled in the wallet.",
        error: "Error: ",
        txHash: "Submitted transaction hash:",
      };

  useEffect(() => {
    try {
      const stored = window.sessionStorage.getItem(storageKey);
      if (stored && TX_HASH_RE.test(stored)) {
        setPendingTxHash(stored);
        setState("needs-recording");
        setMessage(L.pending);
      }
    } catch {
      // Continue without persistent retry state when storage is unavailable.
    } finally {
      setStorageReady(true);
    }
  }, [storageKey, locale]);

  function openInMetaMask() {
    const dappUrl = `${window.location.host}${window.location.pathname}`;
    window.location.assign(`https://metamask.app.link/dapp/${dappUrl}`);
  }

  async function recordCommission(txHash: string) {
    setState("recording");
    setMessage(L.recording);
    setWalletMissing(false);

    try {
      const res = await fetch("/api/commission/mark-paid", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgId, sellerAddress, paymentTxHash: txHash, paymentIds }),
      });
      const result = await res.json().catch(() => ({}));

      if (!res.ok) {
        setState("needs-recording");
        setMessage(`${L.pending} ${result.error ?? result.code ?? `HTTP ${res.status}`}`);
        return;
      }

      try {
        window.sessionStorage.removeItem(storageKey);
      } catch {
        // The server has recorded the payout; storage cleanup is best-effort.
      }
      setPendingTxHash(null);
      setState("done");
      setMessage(L.done);
      setTimeout(() => router.refresh(), 1500);
    } catch (err) {
      setState("needs-recording");
      setMessage(`${L.pending} ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function pay() {
    if (pendingTxHash) {
      await recordCommission(pendingTxHash);
      return;
    }

    const wallet = getWalletProvider();
    if (!wallet) {
      setWalletMissing(true);
      setState("error");
      setMessage(L.noWallet);
      return;
    }

    setWalletMissing(false);
    let submittedTxHash: string | null = null;
    try {
      setState("paying");
      setMessage(L.paying);

      try {
        await wallet.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: BASE_CHAIN_ID }],
        });
      } catch (switchError: any) {
        if (switchError?.code === 4902) {
          await wallet.request({
            method: "wallet_addEthereumChain",
            params: [
              {
                chainId: BASE_CHAIN_ID,
                chainName: "Base",
                nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
                rpcUrls: ["https://mainnet.base.org"],
                blockExplorerUrls: ["https://basescan.org"],
              },
            ],
          });
        } else {
          throw switchError;
        }
      }

      const accounts = await wallet.request({ method: "eth_requestAccounts" }) as string[];
      const from = accounts[0];
      if (!from) throw new Error("No wallet account was selected");

      const amountRaw = toUsdcRaw(amountUsdc);
      const data =
        "0xa9059cbb" +
        feeAddress.toLowerCase().replace("0x", "").padStart(64, "0") +
        amountRaw.toString(16).padStart(64, "0");

      submittedTxHash = await wallet.request({
        method: "eth_sendTransaction",
        params: [{ from, to: USDC_BASE, data }],
      }) as string;
      if (!TX_HASH_RE.test(submittedTxHash)) {
        throw new Error("Wallet returned an invalid transaction hash; check the wallet before retrying");
      }

      setPendingTxHash(submittedTxHash);
      try {
        window.sessionStorage.setItem(storageKey, submittedTxHash);
      } catch {
        // Keep the hash in component state even if sessionStorage is unavailable.
      }
      await recordCommission(submittedTxHash);
    } catch (err: any) {
      if (submittedTxHash) {
        setPendingTxHash(submittedTxHash);
        setState("needs-recording");
        setMessage(`${L.pending} ${err?.message ?? String(err)}`);
        return;
      }
      if (err?.code === 4001 || /user rejected|user denied/i.test(err?.message ?? "")) {
        setState("idle");
        setMessage(L.cancelled);
        return;
      }
      setState("error");
      setMessage(L.error + (err?.message ?? String(err)));
    }
  }

  const busy = state === "paying" || state === "recording";
  const buttonLabel = pendingTxHash
    ? L.retry
    : state === "paying"
      ? L.paying
      : state === "recording"
        ? L.recording
        : label;

  return (
    <div className="mt-4 w-full sm:w-auto">
      <button
        type="button"
        onClick={pay}
        disabled={busy || !storageReady || paymentIds.length === 0 || !orgId}
        className="min-h-11 w-full rounded bg-blue-600 px-6 py-2 text-white hover:bg-blue-700 disabled:opacity-50 sm:w-auto"
      >
        {buttonLabel}
      </button>
      {message && !busy && (
        <div className="mt-2 space-y-2">
          <p className={`break-words text-sm ${state === "error" ? "text-red-600" : state === "needs-recording" ? "text-amber-700" : "text-green-600"}`} role="status">
            {message}
          </p>
          {pendingTxHash && (
            <p className="break-all font-mono text-xs text-slate-600">
              {L.txHash} {pendingTxHash}
            </p>
          )}
          {walletMissing && (
            <button
              type="button"
              onClick={openInMetaMask}
              className="min-h-11 rounded border border-orange-300 bg-orange-50 px-4 py-2 text-sm font-medium text-orange-900 hover:bg-orange-100"
            >
              {L.openWallet}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
