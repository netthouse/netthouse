"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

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
  feeAddress,
  amountUsdc,
  sellerAddress,
  label,
  locale,
}: {
  feeAddress: string;
  amountUsdc: string;
  sellerAddress: string;
  label: string;
  locale: string;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "paying" | "done" | "error">("idle");
  const [message, setMessage] = useState("");
  const [walletMissing, setWalletMissing] = useState(false);

  const L = locale === "ru"
    ? {
        paying: "Оплачиваем... Подтвердите транзакцию в MetaMask",
        done: "Оплачено! Обновляем...",
        noWallet: "Кошелёк не подключён в этом браузере. Откройте страницу внутри приложения MetaMask.",
        openWallet: "Открыть эту страницу в MetaMask",
        cancelled: "Оплата отменена в кошельке.",
        error: "Ошибка: ",
      }
    : {
        paying: "Paying... Confirm the transaction in MetaMask",
        done: "Paid! Refreshing...",
        noWallet: "No wallet is injected into this browser. Open this page inside the MetaMask app.",
        openWallet: "Open this page in MetaMask",
        cancelled: "Payment was cancelled in the wallet.",
        error: "Error: ",
      };

  function openInMetaMask() {
    const dappUrl = `${window.location.host}${window.location.pathname}`;
    window.location.assign(`https://metamask.app.link/dapp/${dappUrl}`);
  }

  async function pay() {
    const wallet = getWalletProvider();
    if (!wallet) {
      setWalletMissing(true);
      setState("error");
      setMessage(L.noWallet);
      return;
    }

    setWalletMissing(false);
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

      const txHash = await wallet.request({
        method: "eth_sendTransaction",
        params: [{ from, to: USDC_BASE, data }],
      }) as string;

      const res = await fetch("/api/commission/mark-paid", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sellerAddress, paymentTxHash: txHash }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "mark-paid failed");
      }

      setState("done");
      setMessage(L.done);
      setTimeout(() => router.refresh(), 1500);
    } catch (err: any) {
      if (err?.code === 4001 || /user rejected|user denied/i.test(err?.message ?? "")) {
        setState("idle");
        setMessage(L.cancelled);
        return;
      }
      setState("error");
      setMessage(L.error + (err?.message ?? String(err)));
    }
  }

  return (
    <div className="mt-4 w-full sm:w-auto">
      <button
        type="button"
        onClick={pay}
        disabled={state === "paying"}
        className="min-h-11 w-full rounded bg-blue-600 px-6 py-2 text-white hover:bg-blue-700 disabled:opacity-50 sm:w-auto"
      >
        {state === "paying" ? L.paying : label}
      </button>
      {message && state !== "paying" && (
        <div className="mt-2 space-y-2">
          <p className={`break-words text-sm ${state === "error" ? "text-red-600" : "text-green-600"}`} role="status">
            {message}
          </p>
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
