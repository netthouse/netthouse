import {
  createPublicClient,
  createWalletClient,
  http,
  type Chain,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base, baseSepolia } from "viem/chains";
import { verify as sdkVerify, settle as sdkSettle } from "x402/facilitator";
import type { PaymentPayload, PaymentRequirements } from "x402/types";
import { assertLegacyX402SettlementEnabled } from "../lib/x402-settlement-guard.js";
import {
  getX402FacilitatorPrivateKey,
  getX402FacilitatorPrivateKeyEnvName,
  getX402Network,
} from "../lib/x402-config.js";

const NETWORK = getX402Network();
const CHAIN: Chain = NETWORK === "base" ? base : baseSepolia;
const RPC_URL =
  NETWORK === "base"
    ? "https://mainnet.base.org"
    : "https://sepolia.base.org";

/**
 * Объединённый клиент: PublicClient (readContract, verifyTypedData)
 * + WalletClient (sign, sendTransaction). Именно такой ожидает x402 SDK.
 */
function getClient() {
  const keyEnvName = getX402FacilitatorPrivateKeyEnvName(NETWORK);
  const pk = getX402FacilitatorPrivateKey(NETWORK) as `0x${string}` | undefined;
  if (!pk) {
    throw new Error(`${keyEnvName} not set — cannot settle payments`);
  }
  const account = privateKeyToAccount(pk);
  const publicClient = createPublicClient({
    chain: CHAIN,
    transport: http(RPC_URL),
  });
  const walletClient = createWalletClient({
    account,
    chain: CHAIN,
    transport: http(RPC_URL),
  });
  return { ...publicClient, ...walletClient };
}

export async function verify(
  payload: PaymentPayload,
  requirements: PaymentRequirements
) {
  assertLegacyX402SettlementEnabled(NETWORK);
  assertLegacyX402SettlementEnabled(requirements.network);
  const client = getClient() as any;
  return sdkVerify(client, payload, requirements);
}

export async function settle(
  payload: PaymentPayload,
  requirements: PaymentRequirements
) {
  assertLegacyX402SettlementEnabled(NETWORK);
  assertLegacyX402SettlementEnabled(requirements.network);
  const client = getClient() as any;
  return sdkSettle(client, payload, requirements);
}
