# Netthouse fee-split contract prototype

This is an isolated Foundry prototype, not a production-ready payment integration. It does not connect to Base Mainnet or Base Sepolia. `MockEip3009USDC.sol` is test-only and must never be configured as a real payment token.

## Local checks

From this directory:

```sh
forge fmt --check
forge test --summary
scripts/run-anvil-integration.sh
```

The Foundry unit tests use the local EVM and no live chain. The integration runner starts a fresh, non-forked Anvil node bound only to `127.0.0.1:18545` on chain ID `31337`. It deploys the mock token, splitter, and an assertion runner only to that temporary local node, checks the receipt/event, balances, replay rejection and rollback, then stops Anvil. It refuses an already occupied port and the Solidity script itself rejects any chain ID other than `31337`; do not edit those safeguards or point the script at a public RPC.

`foundry.toml` sets unit-test chain ID `84532` to exercise the Base Sepolia EIP-712 chain context. No RPC URL is stored in the project.

## Local constructor smoke test for proposed role addresses

Run `bash scripts/run-anvil-production-config-check.sh` from this directory to deploy the splitter with the proposed quote signer, Treasury and pause guardian on a fresh, non-forked Anvil node bound only to `127.0.0.1:18546` with chain ID `31337`. It verifies the immutable getters, unpaused state, deployed runtime code and local runtime hash. The USDC is a test-only mock, and both the local contract address and runtime hash are explicitly **not** Production values; this runner must never be pointed at a public RPC.

## Guarded Base Mainnet deployment preflight

`script/DeployBaseMainnetFeeSplitter.s.sol` checks chain ID `8453`, canonical USDC address and metadata, the exact approved constructor-role addresses, deployer key/address match, positive deployer ETH balance, and an explicit confirmation string. It verifies the deployed getters and emits the splitter address and runtime code hash. The script has not been independently security-audited and was not executed in this session.

Select the deployer through Foundry's encrypted keystore or a supported hardware signer, pass its public address as `BASE_MAINNET_DEPLOYER_ADDRESS`, and ensure the Foundry sender matches it. Do not place the private key in environment variables, repository files, shell history, logs or chat. Running without Foundry's `--broadcast` simulates the transaction but still requires a read-only Base RPC. Do not add `--broadcast` until the exact build, constructor values, gas funding and deployment transaction have been independently reviewed and explicitly approved. No Base Mainnet deployment has been performed.

For simulation only, set the required non-secret role/deployer addresses and `BASE_MAINNET_DEPLOYMENT_CONFIRM=DEPLOY_NETTHOUSE_FEE_SPLITTER_TO_BASE_MAINNET` in the local environment, then run:

```sh
forge script script/DeployBaseMainnetFeeSplitter.s.sol:DeployBaseMainnetFeeSplitterScript \
  --rpc-url "$BASE_MAINNET_RPC_URL" \
  --chain-id 8453 \
  --account "$FOUNDRY_ACCOUNT" \
  --sender "$BASE_MAINNET_DEPLOYER_ADDRESS" \
  -vvv
```

This command omits `--broadcast`; it must not be used as evidence that the contract was deployed.

## Verified Circle USDC parameters

Read-only checks confirmed Base Mainnet USDC at `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (chain ID `8453`, name `USD Coin`, version `2`, 6 decimals) and Base Sepolia USDC at `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (chain ID `84532`, name `USDC`, version `2`, 6 decimals). Both verified ABIs contain `receiveWithAuthorization` overloads for both packed `bytes signature` and separate `v,r,s`; the splitter uses the latter. Since the domain name differs between networks, clients must sign buyer authorization with the correct token name. Sources and exact `DOMAIN_SEPARATOR()` values are in [the verification notes](../docs/x402-usdc-base-verification-notes-2026-12-07.md).

## Prototype behavior and limits

`NetthouseFeeSplitter` accepts a quote signed by the configured quote signer. Its EIP-712 digest commits to seller, treasury, fee basis points, gross amount, token, chain ID, splitter address, resource and policy hashes, expiry, and salt. That digest must be the buyer's EIP-3009 `ReceiveWithAuthorization.nonce`. The contract caps fees at 1,000 bps, calculates the fee in integer atomic units with floor rounding, receives USDC, then transfers seller net and fee in the same transaction.

Configuration is immutable. A separate pause guardian can irreversibly pause settlements; recovery requires a separately reviewed deployment. This prototype does not implement quote issuance, x402 v2 facilitator/client/server integration, SDK migration, database reconciliation, monitoring, or a production deployment.

The marketing website remains available, but the paid x402 API and atomic fee split are not ready for Production. No new public-chain deployment or payment is authorized by these local tests. The previous authorization for one 0.05 USDC Base Sepolia payment has already been used. See the [implementation status](../docs/x402-fee-split-implementation-status-2026-12-07.md) for remaining work.
