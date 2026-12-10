#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FOUNDRY_BIN="${FOUNDRY_BIN:-$HOME/.foundry/bin}"
export PATH="$FOUNDRY_BIN:$PATH"
RPC_URL="http://127.0.0.1:18545"
PORT="18545"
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
forge script script/AnvilFeeSplitIntegration.s.sol:AnvilFeeSplitIntegrationScript \
  --rpc-url "$RPC_URL" --chain-id 31337 --broadcast --slow -vvv

python3 - "$RPC_URL" "$ROOT/broadcast/AnvilFeeSplitIntegration.s.sol/31337/run-latest.json" <<'PY'
import json
import subprocess
import sys
import urllib.request

rpc_url, artifact_path = sys.argv[1:]
with open(artifact_path, encoding="utf-8") as f:
    artifact = json.load(f)
run_tx = next(
    tx for tx in artifact["transactions"]
    if tx.get("transactionType") == "CALL"
    and tx.get("contractName") == "AnvilFeeSplitIntegrationRunner"
    and (tx.get("function") or "").startswith("run(")
)
transaction_hash = run_tx["hash"]

def rpc(method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    request = urllib.request.Request(
        rpc_url, data=body, headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        result = json.load(response)
    if "error" in result:
        raise RuntimeError(result["error"])
    return result["result"]

def cast_keccak(signature):
    result = subprocess.check_output(["cast", "keccak", signature], text=True).strip()
    return result.lower()

def topic_address(topic):
    return "0x" + topic[-40:]

def data_words(data):
    body = data[2:]
    return [body[i:i + 64] for i in range(0, len(body), 64)]

def balance(token, account):
    calldata = "0x70a08231" + account[2:].lower().rjust(64, "0")
    return int(rpc("eth_call", [{"to": token, "data": calldata}, "latest"]), 16)

assert int(rpc("eth_chainId", []), 16) == 31337, "not local Anvil chain ID 31337"
receipt = rpc("eth_getTransactionReceipt", [transaction_hash])
assert receipt and receipt["status"] == "0x1", "runner transaction failed"
payment_topic = cast_keccak(
    "PaymentSplit(address,address,address,address,uint256,uint256,uint256,bytes32,bytes32,bytes32)"
)
assertions_topic = cast_keccak(
    "AnvilIntegrationAssertions(address,address,address,bytes32,bool,bool,bool)"
)
authorization_topic = cast_keccak("AuthorizationUsed(address,address,bytes32,uint256)")
logs = receipt["logs"]
payments = [log for log in logs if log["topics"][0].lower() == payment_topic]
assertions = [log for log in logs if log["topics"][0].lower() == assertions_topic]
authorizations = [log for log in logs if log["topics"][0].lower() == authorization_topic]
assert len(payments) == 1, f"expected one PaymentSplit event, got {len(payments)}"
assert len(assertions) == 1, f"expected one assertion event, got {len(assertions)}"
assert len(authorizations) == 1, f"expected one committed authorization event, got {len(authorizations)}"

payment = payments[0]
payment_words = data_words(payment["data"])
token = "0x" + payment_words[0][-40:]
gross, fee, seller_net = (int(x, 16) for x in payment_words[1:4])
assert (gross, fee, seller_net) == (1_000_009, 50_000, 950_009), "wrong split values"

assertion = assertions[0]
buyer = topic_address(assertion["topics"][3])
splitter = topic_address(assertion["topics"][2])
seller = topic_address(payment["topics"][2])
fee_recipient = topic_address(payment["topics"][3])
assert topic_address(payment["topics"][1]).lower() == buyer.lower(), "payer mismatch"
assert topic_address(assertion["topics"][1]).lower() == token.lower(), "token mismatch"
assert topic_address(assertion["topics"][2]).lower() == splitter.lower(), "splitter mismatch"
assert int(rpc("eth_call", [{"to": token, "data": "0x" + cast_keccak("failRecipient()")[2:10]}, "latest"]), 16) == 0, "mock fail mode left enabled"

assertion_words = data_words(assertion["data"])
flags = [int(value, 16) == 1 for value in assertion_words[1:4]]
assert flags == [True, True, True], f"replay/rollback checks failed: {flags}"
balances = {
    "buyer": balance(token, buyer),
    "seller": balance(token, seller),
    "feeRecipient": balance(token, fee_recipient),
    "splitter": balance(token, splitter),
}
assert balances == {
    "buyer": 1_000_009,
    "seller": 950_009,
    "feeRecipient": 50_000,
    "splitter": 0,
}, f"unexpected final balances: {balances}"

print(json.dumps({
    "result": "PASS",
    "chainId": 31337,
    "localNonForkAnvil": True,
    "runnerTransaction": transaction_hash,
    "receiptStatus": receipt["status"],
    "receiptBlock": int(receipt["blockNumber"], 16),
    "paymentSplitEvents": len(payments),
    "gross": gross,
    "fee": fee,
    "sellerNet": seller_net,
    "replayRejected": flags[0],
    "sellerTransferRollback": flags[1],
    "feeTransferRollback": flags[2],
    "finalBalances": balances,
}, indent=2))
PY
