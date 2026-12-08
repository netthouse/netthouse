import { privateKeyToAccount } from "viem/accounts";
import {
  FEE_SPLIT_ASSET_TRANSFER_METHOD,
  USDC_EIP712_VERSION,
  hashPolicy,
  hashResourceUrl,
  randomQuoteSalt,
  signFeeQuote,
  type FeeQuote,
} from "@netthouse/sdk/x402-v2";

export const NETWORK = "eip155:31337" as const;
export const ASSET = "0x00000000000000000000000000000000000000a1" as const;
export const SPLITTER = "0x00000000000000000000000000000000000000b1" as const;
export const QUOTE_ACCOUNT = privateKeyToAccount(`0x${"0".repeat(63)}1`);
export const BUYER_ACCOUNT = privateKeyToAccount(`0x${"0".repeat(63)}2`);
export const SELLER_ACCOUNT = privateKeyToAccount(`0x${"0".repeat(63)}3`);
export const FEE_RECIPIENT_ACCOUNT = privateKeyToAccount(`0x${"0".repeat(63)}4`);
export const RELAYER_ACCOUNT = privateKeyToAccount(`0x${"0".repeat(63)}5`);
export const NOW = 1_900_000_000;

export const RESOURCE_URL = "http://localhost/x402/v2/local/market-data";

export async function makeFeeQuoteEnvelope(resourceUrl = RESOURCE_URL) {
  const quote: FeeQuote = {
    seller: SELLER_ACCOUNT.address,
    feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
    feeBps: 1_000,
    gross: "50000",
    token: ASSET,
    chainId: "31337",
    splitter: SPLITTER,
    resourceHash: hashResourceUrl(resourceUrl),
    policyHash: hashPolicy("local-test-policy", 1),
    expiry: String(NOW + 60),
    salt: randomQuoteSalt(),
  };
  return signFeeQuote(quote, QUOTE_ACCOUNT);
}

export async function makePaymentRequirements(resourceUrl = RESOURCE_URL) {
  const feeSplitQuote = await makeFeeQuoteEnvelope(resourceUrl);
  return {
    scheme: "exact",
    network: NETWORK,
    amount: "50000",
    asset: ASSET,
    payTo: SPLITTER,
    maxTimeoutSeconds: 60,
    extra: {
      assetTransferMethod: FEE_SPLIT_ASSET_TRANSFER_METHOD,
      name: "USD Coin",
      version: USDC_EIP712_VERSION,
      feeSplitQuote,
    },
  };
}
