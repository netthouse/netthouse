# x402 fee-split Production blockers — updated 2026-12-09

## Release state

PR #19 remains open from `work/x402-fee-split-main-ready-569568c` into `main`. Its published head is `6339182c6b1b3fa5d5c3a138bda9b34b29011dae`; base is `ade65d69a27da1f7ca5580e900638612230cb758`. GitHub Actions `lint-and-build` and the Vercel Preview check pass on that head. The PR is mergeable, but no formal review has been submitted. [1]

The Render screen supplied earlier showed `netthouse-api` on `main` at `ade65d6`; its listed variables included legacy `X402_NETWORK`, `X402_PRIVATE_KEY` and `X402_SELLER_ADDRESS`, but not `X402_V2_PRODUCTION_ENABLED`. Render has not been changed and Production remains off.

The local worktree contains a further follow-up over the pushed PR head. It checks required unique indexes and constraints at startup, revalidates cached terminal receipts on every network, and makes in-memory lease-fenced mutations fail closed without a current-owner validator. This follow-up has not been pushed. No merge, Render change, remote database query/migration, Mainnet RPC call, contract deployment, payment or invoice was performed.

## Local validation

API typecheck passes and the full API unit suite passes **335 tests with 1 skipped**. The temporary loopback PostgreSQL suite passes **15/15**, including real startup-gate checks against migration-created catalogs. A local Anvil HTTP-to-contract E2E on chain 31337 passes **1/1**, including recovery and replay rejection. `drizzle-kit check` and `git diff --check` pass. API lint completes with 75 warnings and no errors.

`forge fmt --check` passes, Foundry tests pass **30/30**, and `forge build --offline` succeeds. Static analysis still reports warnings involving external-call/reentrancy behavior, `ecrecover`, timestamps, event ordering and rounding. These results apply only to the local worktree and are not GitHub checks on a pushed commit.

Read-only review found three additional issues, all fixed locally with regression tests: the startup schema gate now requires key unique indexes and constraints, cached confirmed/failed results are revalidated against canonical block hashes on every network, and the in-memory store rejects stale lease-owner tokens. Base Production also requires the receipt to pass the finalized-head check. An external Solidity security audit remains outstanding.

## Remaining blockers

1. **Publish the latest local follow-up.** Push it to PR #19 and wait for checks on the resulting head. Formal review is also outstanding.
2. **Qualify the Base RPC.** Production requires the configured provider to return a valid `finalized` block tag at startup and during settlement. The service trusts one RPC endpoint. Base documents L2 inclusion, L1 batch inclusion and L1 batch finality as increasing security stages. It describes L1 batch finality as roughly 20 minutes or 64 L1 blocks. The 5-day withdrawal window applies to L2-to-L1 withdrawals, not ordinary Base L2 payments. [2] [3]
3. **Accept residual fee risk.** All-in caps limit estimated L2/L1/operator reserves before broadcast, not absolute final spend.
4. **Deploy and verify the splitter.** No Base Mainnet splitter address is established. Confirm deployment roles and runtime code hash, and complete independent Solidity security review.
5. **Qualify Production database rollout.** Migrations 0015–0019 and backup/restore/rollback have only been exercised on disposable loopback PostgreSQL. No remote migration was run or authorized.
6. **Complete operations setup.** Render flag and Production secrets are not configured. Set and verify the approved RPC and splitter, price/fee/finality policy, secret custody, relayer/pause-guardian gas funding, alert ownership and incident/pause runbook.

Selected pilot limits remain 10 settlements/day, `0.00005 ETH` daily and `0.000005 ETH` per-settlement for L2, plus `0.0001 ETH` daily and `0.00001 ETH` per-settlement for estimated all-in reserve. These are not Render values and do not guarantee a hard bound on final expenditure.

## References

[1]: https://github.com/netthouse/netthouse/pull/19 "Netthouse PR 19"
[2]: https://docs.base.org/specifications/transactions/transaction-finality "Base transaction finality"
[3]: https://docs.base.org/base-chain/api-reference/rpc-overview "Base RPC overview"
