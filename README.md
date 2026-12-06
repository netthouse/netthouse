# Netthouse

**Developer preview for AI-agent payment workflows.**
Explore a double-entry ledger, transaction tooling, and the HTTP x402 protocol.

**Live:** [netthouse.com](https://netthouse.com) · [Dashboard](https://app.netthouse.com) · [Docs](https://netthouse.com/docs)

> **x402 service status:** Hosted settlement is currently unavailable. The Production API returns HTTP 503 for x402 resources. The Preview catalog currently advertises a zero-address test recipient. Do not send an `X-PAYMENT` header or use a funded wallet with the hosted demo. This status will be removed only after a safe testnet recipient and end-to-end settlement are verified.

## Features

- **Double-entry ledger** — every transaction balances; money is never created or destroyed
- **x402 protocol exploration** — inspect the HTTP 402 / `X-PAYMENT` integration pattern; hosted settlement is currently unavailable
- **Automatic clearing** — review and apply clearing for opposing flows in the workspace
- **Scoped API keys** — admin / write / read / transact permissions, revocable anytime
- **Multi-currency accounts** — USD, EUR, tokens; crisp balances per account
- **EN/RU dashboard** — protected by Clerk auth, live data, clearing analytics

## Read-only status check

This request checks the current Production API status. It does not create an invoice or submit a payment:

```bash
curl -i https://api.netthouse.com/discover
```

The endpoint currently returns `503` while hosted x402 settlement is disabled. Do not run a client that signs or sends `X-PAYMENT` until the service status above changes.

The TypeScript SDK integration example remains available for developers building against their own compatible x402 server:

```bash
npm install @netthouse/sdk
```

```ts
import { createX402Client } from "@netthouse/sdk";

const client = createX402Client({
  privateKey: process.env.BUYER_PRIVATE_KEY as `0x${string}`,
});

const result = await client.fetch("https://your-x402-server.example/resource");

console.log(await result.response.json());
```

Use a dedicated test wallet and verify the server's network, asset, recipient, and amount before authorizing any payment.

### Dashboard API

Organization, account, transaction, clearing, payment and API-key management routes are protected by Clerk JWT authentication. They are not public endpoints and must not be called without:

```http
Authorization: Bearer <CLERK_SESSION_JWT>
```

API keys for external integrations are issued from the Netthouse dashboard. Dashboard users sign in through Clerk at [app.netthouse.com](https://app.netthouse.com).

Full guide: [netthouse.com/docs](https://netthouse.com/docs)

## Stack

TypeScript monorepo (pnpm + Turborepo):

- **API** — Fastify 5, Drizzle ORM, Postgres (Neon)
- **Dashboard** — Next.js 16, Clerk auth, i18n EN/RU
- **Site & docs** — Next.js 16, Tailwind 4
- **Deploy** — Render (API, web, site), Neon (DB), Cloudflare (DNS + Email Routing)

## Local development

```bash
pnpm install
docker compose up -d
pnpm --filter @netthouse/api dev
pnpm --filter @netthouse/web dev
pnpm --filter @netthouse/site dev
```

## License

MIT
