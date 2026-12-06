# Promotion status — English-speaking developers

Audience: AI-agent, MCP-server, and API developers in the US, Canada, UK, Europe, and global developer communities. Do not target Kazakhstan/CIS for this campaign.

## Current launch gate (checked Dec 5, 2026)

- `https://api.netthouse.com/health` responds 200.
- `GET https://api.netthouse.com/discover` responds 503 with `X402_MAINNET_SETTLEMENT_DISABLED`.
- The Preview API responds 200 for `/discover` and advertises Base Sepolia, but its current `payTo` is `0x0000000000000000000000000000000000000000`.
- No `X-PAYMENT` header was sent and no transaction was created during these checks.
- Do not promote Netthouse as a live x402 payment service and do not run the existing auto-paying demo until a valid test recipient is configured and a testnet settlement is explicitly approved and verified.

## What can be said now

Netthouse is a developer preview for exploring HTTP 402/x402 integration patterns and ledger workflows. Hosted x402 settlement is currently unavailable. CoinPayments checkout is only for Netthouse subscriptions and is a separate payment flow; it does not mean x402 settlement works.

The public product audience for this first phase is English-speaking developers in the US/Europe and global technical communities. No location-based claims or country-specific eligibility claims are part of this campaign.

## Drafts

- `twitter-launch.md` contains a short request-for-feedback draft. It is not approved for publication and should not claim that a paid x402 demo is live.
- `devto-article.md` and `hn-show.md` contain older, unverified claims about mainnet payments, Stripe, SDKs, and live settlement. **Do not publish either draft** until each technical and commercial claim is checked against the currently deployed service.

## Next engineering gate before a real demo

1. Configure a dedicated testnet recipient address that is not the zero address; never use the business mainnet wallet.
2. Confirm Preview `/discover` returns Base Sepolia, the correct test USDC contract, the dedicated recipient, and expected amounts.
3. Only after explicit approval, test one clearly scoped Base Sepolia transaction with test tokens and verify the transaction on Sepolia Basescan.
4. Restore Production x402 only after spend caps and an emergency stop are enforced, then confirm `/discover` no longer returns 503 before describing it as live.
