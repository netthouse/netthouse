import { createPublicClient, http, type Hex } from "viem";
import { base } from "viem/chains";

export const BASE_USDC_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4F71b54bdA02913";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export type CommissionTransferFailure =
  | "INVALID_INPUT"
  | "WRONG_CHAIN"
  | "TRANSACTION_NOT_FOUND"
  | "TRANSACTION_NOT_CONFIRMED"
  | "TRANSACTION_REVERTED"
  | "WRONG_TOKEN"
  | "WRONG_SENDER"
  | "TRANSFER_AMOUNT_MISMATCH";

export type CommissionTransferResult =
  | { verified: true; blockNumber: string }
  | { verified: false; reason: CommissionTransferFailure };

export type CommissionTransferInput = {
  txHash: string;
  sellerAddress: string;
  feeAddress: string;
  amountRaw: bigint;
};

function normalizeAddress(value: string): string | null {
  return /^0x[a-f0-9]{40}$/i.test(value) ? value.toLowerCase() : null;
}

function addressFromTopic(topic: string | undefined): string | null {
  if (!topic || !/^0x[0-9a-f]{64}$/i.test(topic)) return null;
  return `0x${topic.slice(-40)}`.toLowerCase();
}

function isNotFoundError(error: unknown): boolean {
  const value = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /not found|could not be found|unknown transaction|does not exist/i.test(value);
}

/**
 * Verifies a completed Base mainnet USDC transfer using read-only RPC calls.
 * No wallet signing or transaction submission occurs in this helper.
 * RPC connectivity errors are thrown so the caller can fail closed with 502.
 */
export async function verifyBaseUsdcCommissionTransfer(
  input: CommissionTransferInput
): Promise<CommissionTransferResult> {
  const seller = normalizeAddress(input.sellerAddress);
  const feeAddress = normalizeAddress(input.feeAddress);
  if (
    !/^0x[0-9a-f]{64}$/i.test(input.txHash) ||
    !seller ||
    !feeAddress ||
    input.amountRaw <= 0n
  ) {
    return { verified: false, reason: "INVALID_INPUT" };
  }

  const client = createPublicClient({
    chain: base,
    transport: http(process.env.BASE_RPC_URL ?? "https://mainnet.base.org"),
  });

  const chainId = await client.getChainId();
  if (chainId !== base.id) return { verified: false, reason: "WRONG_CHAIN" };

  const txHash = input.txHash.toLowerCase() as Hex;
  let transaction;
  try {
    transaction = await client.getTransaction({ hash: txHash });
  } catch (error) {
    if (isNotFoundError(error)) {
      return { verified: false, reason: "TRANSACTION_NOT_FOUND" };
    }
    throw error;
  }

  let receipt;
  try {
    receipt = await client.getTransactionReceipt({ hash: txHash });
  } catch (error) {
    if (isNotFoundError(error)) {
      return { verified: false, reason: "TRANSACTION_NOT_CONFIRMED" };
    }
    throw error;
  }

  if (transaction.hash.toLowerCase() !== txHash || receipt.transactionHash.toLowerCase() !== txHash) {
    return { verified: false, reason: "INVALID_INPUT" };
  }
  if (receipt.status !== "success") {
    return { verified: false, reason: "TRANSACTION_REVERTED" };
  }
  if (normalizeAddress(transaction.to ?? "") !== BASE_USDC_ADDRESS.toLowerCase()) {
    return { verified: false, reason: "WRONG_TOKEN" };
  }
  if (normalizeAddress(transaction.from) !== seller) {
    return { verified: false, reason: "WRONG_SENDER" };
  }

  let receivedAmount = 0n;
  for (const log of receipt.logs) {
    if (
      normalizeAddress(log.address) !== BASE_USDC_ADDRESS.toLowerCase() ||
      log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC
    ) {
      continue;
    }

    const from = addressFromTopic(log.topics[1]);
    const to = addressFromTopic(log.topics[2]);
    if (from !== seller || to !== feeAddress) continue;

    try {
      receivedAmount += BigInt(log.data);
    } catch {
      return { verified: false, reason: "TRANSFER_AMOUNT_MISMATCH" };
    }
  }

  if (receivedAmount !== input.amountRaw) {
    return { verified: false, reason: "TRANSFER_AMOUNT_MISMATCH" };
  }

  return { verified: true, blockNumber: receipt.blockNumber.toString() };
}
