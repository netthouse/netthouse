# x402 fee-split Production blockers — updated 2026-12-09

## Release state

PR #19 remains open from `work/x402-fee-split-main-ready-569568c` into `main`. Its published head is `df2a68741ad5e68f2fa77fcf1b7e97586afdf690`; base is `ade65d69a27da1f7ca5580e900638612230cb758`. GitHub Actions `lint-and-build` and Vercel Preview checks pass on that head. The PR is mergeable, but no formal review has been submitted. [1]

The Render screen supplied earlier showed `netthouse-api` on `main` at `ade65d6`; its listed variables included legacy `X402_NETWORK`, `X402_PRIVATE_KEY` and `X402_SELLER_ADDRESS`, but not `X402_V2_PRODUCTION_ENABLED`. Render has not been changed and Production remains off.

The local worktree is based on the pushed PR head. It adds Base `finalized`-block gating, terminal receipt/reorg audits, fair audit scheduling, validation before cached terminal responses, and lease-fenced review transitions. This follow-up has not been pushed. No merge, Render change, remote database query/migration, Mainnet RPC call, contract deployment, payment or invoice was performed.

## Local validation

API typecheck passes and the full API unit suite passes **332 tests with 1 skipped**. The temporary loopback PostgreSQL suite passes **14/14**. A local Anvil HTTP-to-contract E2E on chain 31337 passes **1/1**, including recovery and replay rejection. `drizzle-kit check` and `git diff --check` pass. API lint completes with 75 warnings and no errors.

`forge fmt --check` passes, Foundry tests pass **30/30**, and `forge build --offline` succeeds. Static analysis still reports warnings involving external-call/reentrancy behavior, `ecrecover`, timestamps, event ordering and rounding. These results apply only to the local worktree and are not GitHub checks on a pushed commit.

Two independent internal read-only reviews found three medium issues. The code now reserves batch slots for due terminal audits, revalidates cached Base terminal results against the current receipt and finalized head, and rejects finalized-block responses without a valid hash. Regression tests cover these fixes. An external Solidity security audit remains outstanding.

## Remaining blockers

1. **Review and publish the finality follow-up.** Obtain review of the local changes, push the follow-up to PR #19, and wait for checks on the resulting head.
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
