# @netthouse/sdk

> Pay for HTTP resources with USDC — in one line of code.

TypeScript clients for the [x402 payment protocol](https://www.x402.org). The legacy `createX402Client` handles Base Sepolia x402 resources. Netthouse's Base Mainnet fee-split endpoint uses the dedicated `@netthouse/sdk/x402-v2` client below.

No accounts. No API keys. No invoices. Just a wallet and a fetch.

> **Network status:** `createX402Client` is the legacy Base Sepolia path. For Netthouse's Base Mainnet fee-split market-data endpoint, use `createNetthouseX402V2Client` from `@netthouse/sdk/x402-v2`.

## Install

```bash
npm install @netthouse/sdk
```

## Quickstart

```typescript
import { createX402Client } from "@netthouse/sdk";

const client = createX402Client({
  privateKey: process.env.WALLET_PRIVATE_KEY as `0x${string}`,
});

// Any paid URL. SDK pays automatically on HTTP 402.
const { response, paid } = await client.fetch(
  "https://api.netthouse.com/premium/data"
);

if (response.ok) {
  const data = await response.json();
  console.log(data);         // the paid resource
  console.log("paid:", paid); // true
}
```

## Base Mainnet fee-split x402 v2

Use this client for `https://api.netthouse.com/x402/v2/market-data`. If settlement is still pending, the SDK retries with the exact same signed `PAYMENT-SIGNATURE` header. It does not create a second authorization. The default recovery window is one hour.

```typescript
import { createNetthouseX402V2Client } from "@netthouse/sdk/x402-v2";
import type { Address } from "viem";

const client = createNetthouseX402V2Client({
  privateKey: process.env.NETTHOUSE_PAYER_PRIVATE_KEY as `0x${string}`,
  network: "eip155:8453",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  splitter: "0xBC64Bc37834a152780D6072DcBcd50668B567f2a",
  feeRecipient: "0xD4Df4b9106D6f61555ecDC757afA83dc099A4Eaa",
  assetDomainName: "USD Coin",
  quoteSigner: process.env.NETTHOUSE_X402_V2_QUOTE_SIGNER_ADDRESS as Address,
  maxAmountPerPayment: "50000", // 0.05 USDC, in atomic units
  maxSettlementWaitMs: 60 * 60 * 1_000,
});

const result = await client.fetch("https://api.netthouse.com/x402/v2/market-data");
if (result.paid && result.response.ok) {
  const data = await result.response.json();
  console.log(data);
} else if (result.settlement?.errorReason === "settlement_pending") {
  console.error("Settlement still pending:", result.settlement.transaction);
} else {
  throw new Error(`Payment not confirmed: ${result.settlement?.errorReason ?? result.response.status}`);
}
```

If the recovery window expires with `settlement_pending`, keep the returned transaction hash and do not call `client.fetch` again. Resume with the exact header returned as `result.paymentHeader`:

```typescript
if (!result.paymentHeader) throw new Error("The original signed payment header is unavailable");
const recovery = await fetch("https://api.netthouse.com/x402/v2/market-data", {
  headers: { "PAYMENT-SIGNATURE": result.paymentHeader },
});
```

## Discover paid resources

Ask a server what it sells before paying:

```typescript
const catalog = await client.discover("https://api.netthouse.com");

for (const item of catalog) {
  const req = item.accepts[0];
  const price = Number(req.maxAmountRequired) / 1_000_000; // USDC has 6 decimals
  console.log(`${item.resource} — ${price} USDC on ${req.network}`);
}
// → /premium/data — 0.1 USDC on base-sepolia
```

## API

### `createX402Client(config)`

| Field | Type | Description |
|---|---|---|
| `privateKey` | `0x${string}` | Private key of the payer wallet (USDC holder) |

Returns an `X402Client` instance.

### `client.fetch(url, init?)`

Performs a normal `fetch`. If the server responds **402 Payment Required**, the SDK:

1. reads payment requirements from the response,
2. selects a USDC requirement for Base networks,
3. signs an EIP-3009 `transferWithAuthorization` off-chain,
4. retries the request with the `X-PAYMENT` header.

Returns `{ response: Response, paid: boolean, paymentHeader?: string }`.

### `client.discover(baseUrl)`

Fetches `GET {baseUrl}/discover` and returns `DiscoveredResource[]` per the x402 discovery spec.

### `client.address`

The payer wallet address (`0x...`).

## How x402 works

```
agent                     server                    facilitator
  |  GET /resource           |                            |
  |------------------------->|                            |
  |      402 + requirements  |                            |
  |<-------------------------|                            |
  |  sign EIP-3009 (off-chain)                            |
  |  GET /resource + X-PAYMENT                            |
  |------------------------->|  verify + settle           |
  |                          |--------------------------->|
  |                          |     on-chain USDC transfer |
  |        200 + resource    |                            |
  |<-------------------------|                            |
```

- **Scheme:** `exact` (fixed price per request)
- **Asset:** USDC on Base (mainnet) / Base Sepolia (testnet)
- **Gas:** paid by the facilitator — the seller receives USDC gasless

## Networks

| Network | Chain ID | USDC |
|---|---|---|
| Base (mainnet) | 8453 | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |
| Base Sepolia | 84532 | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |

## Security

- Never commit private keys. Use environment variables or a secret manager.
- The payer wallet only signs transfer authorizations for the exact amounts it chooses to pay.
- Verify `txHash` from server responses on [basescan.org](https://basescan.org) if you need independent proof of payment.

## Local testnet demo (payment-capable)

This script automatically signs and submits a payment when it receives HTTP 402. Do not run it against the Netthouse Production API or Preview: Production settlement is disabled, and the current Preview catalog advertises an invalid zero-address recipient. If testing your own local x402 server, use only a dedicated test wallet, confirm the network, token, amount, and recipient first, and never use a funded mainnet wallet.

```bash
git clone https://github.com/netthouse/netthouse
cd netthouse/apps/api
X402_BUYER_PRIVATE_KEY=0x... node scripts/demo-agent.mjs
```

Full docs: [netthouse.com/docs](https://netthouse.com/docs)

## License

MIT © 2026 Netthouse
