# x402 fee-split Production blockers — updated 2026-12-09

## Release state

> Это снимок состояния на 9 декабря. Актуальные локальные проверки и оставшиеся действия на 10 декабря приведены в [отчёте подготовки к Production](x402-fee-split-production-readiness-2026-12-10.md).

PR #19 remains open and unmerged from `work/x402-fee-split-main-ready-569568c` into `main`. Its published head is `d3d1d1e9e6995d184802ce4e44844577706400fc`; base is `ade65d69a27da1f7ca5580e900638612230cb758`. It is mergeable. GitHub Actions `lint-and-build` and the Vercel Preview check pass on d3d1d1e. No formal review has been submitted. The PR description still reports old test counts. [1] [4] [9]

The Render screen supplied earlier showed `netthouse-api` on `main` at `ade65d6`; its listed variables included legacy `X402_NETWORK`, `X402_PRIVATE_KEY` and `X402_SELLER_ADDRESS`, but not `X402_V2_PRODUCTION_ENABLED`. Render has not been changed and Production remains off.

The code follow-up was published as `14f66d6`; commit `d3d1d1e` adds exact schema-definition checks and the `sslmode=verify-full` Production database requirement. No merge, Render change, remote database query/migration, Mainnet RPC call, contract deployment, payment or invoice was performed.

## Local validation

API typecheck passes. The current local worktree passes production-config unit tests **13/13** and the full API unit suite **335 passed, 1 skipped**. The temporary loopback PostgreSQL suite passes **15/15**, including catalog checks for incorrect indexes and constraints. A local Anvil HTTP-to-contract E2E on chain 31337 passes **1/1**, including recovery and replay rejection. `drizzle-kit check` and `git diff --check` pass. API lint completes with 75 warnings and no errors.

`forge fmt --check` passes, Foundry tests pass **30/30**, and `forge build --offline` succeeds. Static analysis still reports warnings involving external-call/reentrancy behavior, `ecrecover`, timestamps, event ordering and rounding. These results apply only to the local worktree and are not GitHub checks on a pushed commit.

Read-only review found three issues that are already included in published commit `14f66d6`: cached terminal results are revalidated against canonical block hashes, the in-memory store rejects stale lease-owner tokens, and Base Production requires the receipt to pass the finalized-head check. Commit `d3d1d1e` adds exact unique-index key columns and predicates plus each required constraint definition, not just object names. PostgreSQL tests install wrong definitions under expected names and confirm startup fails. Production config tests also require exactly one `sslmode=verify-full`; `sslmode=require` is rejected. In postgres.js 3.4.9, `require` sets `rejectUnauthorized=false`; `verify-full` leaves Node TLS verification enabled. [5] [6] [7] [8]

## Remaining blockers

1. **Obtain independent review.** PR #19 still has no formal review, and the Solidity security audit remains outstanding. [9]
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
[4]: https://api.github.com/repos/netthouse/netthouse/commits/d3d1d1e9e6995d184802ce4e44844577706400fc/check-runs "GitHub checks on d3d1d1e"
[5]: https://github.com/porsager/postgres/blob/v3.4.9/src/index.js "postgres.js 3.4.9 URL option parsing"
[6]: https://raw.githubusercontent.com/porsager/postgres/v3.4.9/src/connection.js "postgres.js 3.4.9 TLS handling"
[7]: https://nodejs.org/api/tls.html#tlsconnectoptions-callback "Node.js TLS connect options"
[8]: https://www.postgresql.org/docs/current/libpq-ssl.html "PostgreSQL SSL support"
[9]: https://api.github.com/repos/netthouse/netthouse/pulls/19/reviews "Netthouse PR 19 reviews"
