#!/usr/bin/env bash
set -euo pipefail

export CHAIN=31337

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FOUNDRY_BIN="${FOUNDRY_BIN:-$HOME/.foundry/bin}"
export PATH="$FOUNDRY_BIN:$PATH"
RPC_URL="http://127.0.0.1:18546"
PORT="18546"
ANVIL_LOG="$(mktemp)"

for tool in anvil forge cast python3; do
  command -v "$tool" >/dev/null || {
    echo "Missing required tool: $tool" >&2
    exit 1
  }
done

if cast chain-id --rpc-url "$RPC_URL" >/dev/null 2>&1; then
  echo "Refusing to use $RPC_URL: a node is already listening there." >&2
  exit 1
fi

anvil --host 127.0.0.1 --port "$PORT" --chain-id 31337 --silent >"$ANVIL_LOG" 2>&1 &
ANVIL_PID=$!
cleanup() {
  kill "$ANVIL_PID" >/dev/null 2>&1 || true
  wait "$ANVIL_PID" 2>/dev/null || true
  rm -f "$ANVIL_LOG"
  rm -rf "$ROOT/broadcast/AnvilProductionConfigCheck.s.sol/31337"
  rm -rf "$ROOT/cache/AnvilProductionConfigCheck.s.sol/31337"
}
trap cleanup EXIT

ready=0
for _ in $(seq 1 50); do
  if cast chain-id --rpc-url "$RPC_URL" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.2
done
if [[ "$ready" != 1 ]]; then
  cat "$ANVIL_LOG" >&2
  echo "Local Anvil did not become ready." >&2
  exit 1
fi

CHAIN_ID="$(cast chain-id --rpc-url "$RPC_URL")"
if [[ "$CHAIN_ID" != "31337" ]]; then
  echo "Refusing unexpected chain ID: $CHAIN_ID" >&2
  exit 1
fi

cd "$ROOT"
forge script script/AnvilProductionConfigCheck.s.sol:AnvilProductionConfigCheckScript \
  --rpc-url "$RPC_URL" --chain-id 31337 --broadcast --slow -vv

RUN_FILE="$ROOT/broadcast/AnvilProductionConfigCheck.s.sol/31337/run-latest.json"
readarray -t DEPLOYED_ADDRESSES < <(python3 - "$RUN_FILE" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    artifact = json.load(f)
created = {}
for tx in artifact.get("transactions", []):
    if tx.get("transactionType") == "CREATE":
        name = tx.get("contractName")
        address = tx.get("contractAddress")
        if name and address:
            created[name] = address
for required in ("MockEip3009USDC", "NetthouseFeeSplitter"):
    if required not in created:
        raise SystemExit(f"missing CREATE record for {required}")
print(created["MockEip3009USDC"])
print(created["NetthouseFeeSplitter"])
PY
)
MOCK_USDC="${DEPLOYED_ADDRESSES[0]}"
SPLITTER="${DEPLOYED_ADDRESSES[1]}"
EXPECTED_QUOTE_SIGNER="0x48822a5eA14978e97FDa8dAc7C80b13e85784F94"
EXPECTED_TREASURY="0xD4Df4b9106D6f61555ecDC757afA83dc099A4Eaa"
EXPECTED_PAUSE_GUARDIAN="0x85fFA89Bb98eFfDd1Dd2D71a7DA4C89b47A2DD08"

assert_equal() {
  local label="$1" actual="$2" expected="$3"
  if [[ "${actual,,}" != "${expected,,}" ]]; then
    echo "$label mismatch: got $actual" >&2
    exit 1
  fi
}

assert_equal "chain ID" "$(cast chain-id --rpc-url "$RPC_URL")" "31337"
assert_equal "USDC constructor arg" "$(cast call "$SPLITTER" 'usdc()(address)' --rpc-url "$RPC_URL")" "$MOCK_USDC"
assert_equal "quote signer" "$(cast call "$SPLITTER" 'quoteSigner()(address)' --rpc-url "$RPC_URL")" "$EXPECTED_QUOTE_SIGNER"
assert_equal "treasury" "$(cast call "$SPLITTER" 'feeRecipient()(address)' --rpc-url "$RPC_URL")" "$EXPECTED_TREASURY"
assert_equal "pause guardian" "$(cast call "$SPLITTER" 'pauseGuardian()(address)' --rpc-url "$RPC_URL")" "$EXPECTED_PAUSE_GUARDIAN"
assert_equal "unpaused state" "$(cast call "$SPLITTER" 'paused()(bool)' --rpc-url "$RPC_URL")" "false"

RUNTIME_CODE="$(cast code "$SPLITTER" --rpc-url "$RPC_URL")"
if [[ "$RUNTIME_CODE" == "0x" ]]; then
  echo "Splitter has no deployed runtime code." >&2
  exit 1
fi
RUNTIME_HASH="$(cast keccak "$RUNTIME_CODE")"

printf '{\n  "result": "PASS",\n  "localNonForkAnvil": true,\n  "chainId": 31337,\n  "mockUsdc": "%s",\n  "splitter": "%s",\n  "quoteSigner": "%s",\n  "treasury": "%s",\n  "pauseGuardian": "%s",\n  "paused": false,\n  "runtimeCodeHash": "%s",\n  "note": "Local constructor smoke test only; mock USDC address and hash are not Production values."\n}\n' \
  "$MOCK_USDC" "$SPLITTER" "$EXPECTED_QUOTE_SIGNER" "$EXPECTED_TREASURY" \
  "$EXPECTED_PAUSE_GUARDIAN" "$RUNTIME_HASH"
