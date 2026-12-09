# x402 fee-split Production blockers — updated 2026-12-09

## Release state

PR #19 is open from `work/x402-fee-split-main-ready-569568c` into `main`. Its published head is `7dea6d80e8cccfae1f3bfd4500ff9e06a74f085f`; its base is `ade65d69a27da1f7ca5580e900638612230cb758`. The published PR has green CI and two Vercel Preview checks, but no review. CI runs lint and TypeScript typecheck, not Foundry tests. PR #19 has not been merged. [1]

The Render screen supplied by the owner showed `netthouse-api` on `main` at `ade65d6`. The listed variables included legacy `X402_NETWORK`, `X402_PRIVATE_KEY` and `X402_SELLER_ADDRESS`, but not `X402_V2_PRODUCTION_ENABLED`. The newer x402 v2 code is not in `main`; its Production path stays disabled unless the flag is exactly `true`. Render has not been changed.

Four source fixes are present only in the local worktree and have not been committed or pushed: reject self-seller/self-fee-recipient in the splitter, require all-or-none actual-fee columns, atomically fence reconciliation writes by lease owner, and fail startup when the Production schema is incomplete. These edits are not part of the published PR head yet.

No PR merge, Render change, remote database query or migration, Mainnet RPC call, contract deployment, payment or invoice was performed. Unrelated website edits and generated artifacts remain outside the x402 follow-up.

## Local validation

The combined local worktree passes API typecheck and the API unit suite (**324 passed, 1 skipped**). The disposable loopback PostgreSQL suite passes **13/13**, including stale lease-owner rejection, partial-NULL actual-fee rejection, concurrency and outbox recovery. `drizzle-kit check` and `git diff --check` pass.

`forge fmt --check` passes, Foundry tests pass **30/30**, and `forge build --offline` succeeds. The compiler/static analysis still reports warnings involving external-call/reentrancy behavior, `ecrecover`, timestamp checks, event ordering and rounding. These results are local and do not appear in PR #19 CI.

## Unresolved blockers

1. **The fixes are not published.** Apply the x402-only follow-up to the exact PR #19 head, rerun checks, push that branch, and obtain review before deciding whether to merge.
2. **Deep reorg handling is incomplete.** The reconciliation query scans `reserved`, `prepared`, `submitted` and `unknown` rows. It does not revisit terminal `confirmed` or `failed` settlements after finality. A late reorg policy, monitoring of terminal transaction hashes and a response procedure remain necessary.
3. **Fee caps are estimates, not absolute spend ceilings.** The all-in daily and per-settlement caps govern estimated reserves before broadcast. Actual L1 or operator fees can exceed the estimate if fee inputs change before inclusion.
4. **No verified Mainnet splitter exists.** Deployment, exact role verification, runtime code-hash pinning and independent contract security review remain outstanding. Existing Foundry warnings need review.
5. **Production database rollout is unqualified.** Migrations 0015–0019 and backup/restore/rollback were exercised on temporary loopback PostgreSQL only. No remote migration was run or authorized.
6. **Production operations are not configured.** The v2 flag and Production secrets are absent from the supplied Render screen. The target RPC, final price/fee/finality policy, role-key custody, relayer and pause-guardian gas funding, alert ownership and pause runbook remain to be set and verified.

The selected pilot limits remain 10 settlements/day, `0.00005 ETH` daily and `0.000005 ETH` per-settlement for L2, plus `0.0001 ETH` daily and `0.00001 ETH` per-settlement for the estimated all-in reserve. They are local defaults, not Render values. These limits do not guarantee a hard bound on final on-chain expenditure.

## References

[1]: https://github.com/netthouse/netthouse/pull/19 "Netthouse PR 19"
