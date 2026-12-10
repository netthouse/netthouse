#!/usr/bin/env bash
set -euo pipefail

RUN_ANVIL=0
if [[ "${1:-}" == "--anvil" && "$#" -eq 1 ]]; then
  RUN_ANVIL=1
elif [[ "$#" -ne 0 ]]; then
  echo "Usage: $0 [--anvil]" >&2
  exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
API_ROOT="$REPO_ROOT/apps/api"
PG_BIN_DIR="${PG_BIN_DIR:-}"

if [[ -z "$PG_BIN_DIR" ]]; then
  for candidate in /usr/lib/postgresql/*/bin; do
    if [[ -x "$candidate/initdb" && -x "$candidate/pg_ctl" && -x "$candidate/createdb" ]]; then
      PG_BIN_DIR="$candidate"
    fi
  done
fi

if [[ -z "$PG_BIN_DIR" || ! -x "$PG_BIN_DIR/initdb" || ! -x "$PG_BIN_DIR/pg_ctl" || ! -x "$PG_BIN_DIR/createdb" ]]; then
  echo "PostgreSQL server tools not found. Install PostgreSQL 16 or set PG_BIN_DIR." >&2
  exit 1
fi
if [[ "$(id -u)" -eq 0 ]]; then
  echo "Run this temporary-cluster test as a non-root user; do not use sudo." >&2
  exit 1
fi

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/netthouse-x402-postgres.XXXXXX")"
PGDATA="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
mkdir -p "$SOCKET_DIR"
STARTED=0

cleanup() {
  status=$?
  if [[ "$STARTED" -eq 1 ]]; then
    "$PG_BIN_DIR/pg_ctl" -D "$PGDATA" -m fast -w stop >/dev/null 2>&1 || true
  fi
  if [[ "$status" -ne 0 && -f "$LOG_FILE" ]]; then
    echo "Temporary PostgreSQL log:" >&2
    cat "$LOG_FILE" >&2
  fi
  rm -rf -- "$TMP_ROOT"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

PORT="$(python3 - <<'PY'
import socket
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    print(sock.getsockname()[1])
PY
)"

"$PG_BIN_DIR/initdb" -D "$PGDATA" --no-locale --encoding=UTF8 \
  --auth-local=trust --auth-host=trust --username=x402_test >/dev/null
"$PG_BIN_DIR/pg_ctl" -D "$PGDATA" -l "$LOG_FILE" \
  -o "-h 127.0.0.1 -p $PORT -k $SOCKET_DIR -c listen_addresses=127.0.0.1 -c unix_socket_directories=$SOCKET_DIR -c max_connections=80" \
  -w start >/dev/null
STARTED=1

"$PG_BIN_DIR/createdb" -h 127.0.0.1 -p "$PORT" -U x402_test x402_local_test
DATABASE_URL="postgres://x402_test@127.0.0.1:$PORT/x402_local_test"

echo "Running x402 ledger integration tests against temporary loopback PostgreSQL at 127.0.0.1:$PORT."
echo "No DATABASE_URL is used; this runner creates and removes its own cluster."
if [[ "$RUN_ANVIL" -eq 1 ]]; then
  echo "Anvil mode is opt-in and will use only a separate 127.0.0.1 RPC process; no fork or external chain."
fi
(
  cd "$API_ROOT"
  TEST_ENV=(env -u DATABASE_URL -u NEON_DATABASE_URL -u X402_POSTGRES_ANVIL_E2E X402_POSTGRES_INTEGRATION=1 X402_TEST_POSTGRES_URL="$DATABASE_URL")
  if [[ "$RUN_ANVIL" -eq 1 ]]; then
    TEST_ENV+=(X402_POSTGRES_ANVIL_E2E=1)
  fi
  "${TEST_ENV[@]}" pnpm exec vitest run --config vitest.postgres.config.ts --reporter=verbose
)
