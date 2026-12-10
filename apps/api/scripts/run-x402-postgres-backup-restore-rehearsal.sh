#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
API_ROOT="$REPO_ROOT/apps/api"
DB_ROOT="$REPO_ROOT/packages/db"
SOURCE_MIGRATIONS="$DB_ROOT/drizzle"
PG_BIN_DIR="${PG_BIN_DIR:-}"

if [[ -z "$PG_BIN_DIR" ]]; then
  for candidate in /usr/lib/postgresql/*/bin; do
    if [[ -x "$candidate/initdb" && -x "$candidate/pg_ctl" && -x "$candidate/createdb" && \
          -x "$candidate/psql" && -x "$candidate/pg_dump" && -x "$candidate/pg_restore" ]]; then
      PG_BIN_DIR="$candidate"
    fi
  done
fi

for binary in initdb pg_ctl createdb psql pg_dump pg_restore; do
  if [[ -z "$PG_BIN_DIR" || ! -x "$PG_BIN_DIR/$binary" ]]; then
    echo "Missing PostgreSQL server/client tool: $binary (set PG_BIN_DIR if needed)." >&2
    exit 1
  fi
done
if [[ "$(id -u)" -eq 0 ]]; then
  echo "Run this rehearsal as a non-root user; do not use sudo." >&2
  exit 1
fi
if ! command -v pnpm >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
  echo "This rehearsal requires pnpm and python3 from the repository environment." >&2
  exit 1
fi

# Do not inherit application, Neon, or libpq connection defaults. Every connection below is explicit loopback.
unset DATABASE_URL NEON_DATABASE_URL PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD \
  PGSERVICE PGSERVICEFILE PGSSLMODE PGSSLROOTCERT PGSSLKEY PGSSLCERT PGOPTIONS PGAPPNAME || true

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/netthouse-x402-backup-rehearsal.XXXXXX")"
PGDATA="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
PG_LOG="$TMP_ROOT/postgres.log"
CONFIG_PATH="$DB_ROOT/.x402-backup-rehearsal-$$.config.ts"
CONFIG_BASENAME="$(basename "$CONFIG_PATH")"
STARTED=0
mkdir -p "$SOCKET_DIR"

cleanup() {
  status=$?
  if [[ "$STARTED" -eq 1 ]]; then
    "$PG_BIN_DIR/pg_ctl" -D "$PGDATA" -m fast -w stop >/dev/null 2>&1 || true
  fi
  rm -f -- "$CONFIG_PATH"
  if [[ "$status" -ne 0 ]]; then
    echo "Temporary PostgreSQL log (loopback rehearsal only):" >&2
    [[ -f "$PG_LOG" ]] && tail -n 100 "$PG_LOG" >&2 || true
    for log in "$TMP_ROOT"/drizzle-*.log; do
      [[ -f "$log" ]] || continue
      echo "--- $(basename "$log") ---" >&2
      tail -n 100 "$log" >&2
    done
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
  --auth-local=trust --auth-host=trust --username=x402_rehearsal >/dev/null
"$PG_BIN_DIR/pg_ctl" -D "$PGDATA" -l "$PG_LOG" \
  -o "-h 127.0.0.1 -p $PORT -k $SOCKET_DIR -c listen_addresses=127.0.0.1 -c unix_socket_directories=$SOCKET_DIR -c max_connections=80" \
  -w start >/dev/null
STARTED=1

pg_db() {
  local db="$1"
  shift
  "$PG_BIN_DIR/psql" -X --no-psqlrc -q -v ON_ERROR_STOP=1 \
    -h 127.0.0.1 -p "$PORT" -U x402_rehearsal -d "$db" "$@"
}

create_db() {
  "$PG_BIN_DIR/createdb" -h 127.0.0.1 -p "$PORT" -U x402_rehearsal "$1"
}

assert_eq() {
  local db="$1" query="$2" expected="$3" label="$4" actual
  actual="$(pg_db "$db" -Atc "$query" | tr -d '\r')"
  if [[ "$actual" != "$expected" ]]; then
    echo "FAIL: $label (database=$db; expected='$expected'; actual='$actual')" >&2
    exit 1
  fi
  echo "PASS: $label"
}

make_migration_subset() {
  local max_idx="$1" destination="$2"
  python3 - "$SOURCE_MIGRATIONS" "$destination" "$max_idx" <<'PY'
import json
import pathlib
import shutil
import sys

source = pathlib.Path(sys.argv[1])
destination = pathlib.Path(sys.argv[2])
max_idx = int(sys.argv[3])
journal_path = source / "meta" / "_journal.json"
journal = json.loads(journal_path.read_text())
entries = [entry for entry in journal["entries"] if int(entry["idx"]) <= max_idx]
if not entries:
    raise SystemExit("No migration journal entries selected")
(destination / "meta").mkdir(parents=True, exist_ok=True)
for entry in entries:
    sql_path = source / f"{entry['tag']}.sql"
    if not sql_path.is_file():
        raise SystemExit(f"Missing migration SQL: {sql_path}")
    shutil.copy2(sql_path, destination / sql_path.name)
subset = dict(journal)
subset["entries"] = entries
(destination / "meta" / "_journal.json").write_text(json.dumps(subset, indent=2) + "\n")
print(f"Prepared isolated Drizzle migration set through idx {max_idx}: {entries[-1]['tag']}")
PY
}

run_drizzle_migrate() {
  local db="$1" migrations_dir="$2" allow_failure="${ALLOW_MIGRATION_FAILURE:-0}"
  local log="$TMP_ROOT/drizzle-${db}.log"
  local local_url="postgres://x402_rehearsal@127.0.0.1:${PORT}/${db}"
  if (
    cd "$DB_ROOT"
    env -u DATABASE_URL -u NEON_DATABASE_URL \
      DATABASE_URL="$local_url" \
      X402_REHEARSAL_MIGRATION_DIR="$migrations_dir" \
      pnpm exec drizzle-kit migrate --config "$CONFIG_BASENAME"
  ) >"$log" 2>&1; then
    echo "Drizzle migrate succeeded for $db."
    return 0
  else
    local result=$?
    if [[ "$allow_failure" -eq 1 ]]; then
      echo "Drizzle migrate returned expected non-zero status for $db."
      return "$result"
    fi
    echo "Drizzle migrate failed for $db; see log below." >&2
    cat "$log" >&2
    return "$result"
  fi
}

restore_db() {
  local db="$1" dump="$2"
  create_db "$db"
  "$PG_BIN_DIR/pg_restore" --exit-on-error --no-owner --no-privileges \
    -h 127.0.0.1 -p "$PORT" -U x402_rehearsal -d "$db" "$dump"
}

dump_db() {
  local db="$1" dump="$2"
  "$PG_BIN_DIR/pg_dump" --format=custom --no-owner --no-acl \
    -h 127.0.0.1 -p "$PORT" -U x402_rehearsal -d "$db" -f "$dump"
  chmod 600 "$dump"
  "$PG_BIN_DIR/pg_restore" --list "$dump" >"$dump.list"
  [[ -s "$dump" && -s "$dump.list" ]]
}

cat >"$CONFIG_PATH" <<'EOF'
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/schema.ts",
  out: process.env.X402_REHEARSAL_MIGRATION_DIR ?? "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "",
  },
});
EOF

PRE_0015_DIR="$TMP_ROOT/migrations-through-0013"
THROUGH_0015_DIR="$TMP_ROOT/migrations-through-0015"
make_migration_subset 14 "$PRE_0015_DIR"
make_migration_subset 15 "$THROUGH_0015_DIR"

PRE_DB="x402_pre_upgrade"
UPGRADE_DB="x402_upgrade_rehearsal"
POST_RESTORE_DB="x402_post_restore"
ROLLBACK_RESTORE_DB="x402_pre_upgrade_restore"

printf 'Temporary PostgreSQL cluster: 127.0.0.1:%s (all DBs, logs, and archives are disposable).\n' "$PORT"
echo "Phase 1/6: build a fresh pre-0015 database using Drizzle migrations through 0013."
create_db "$PRE_DB"
run_drizzle_migrate "$PRE_DB" "$PRE_0015_DIR"
assert_eq "$PRE_DB" "SELECT max(created_at)::text FROM drizzle.__drizzle_migrations" "1796151720445" "pre-upgrade migration history ends at 0013"
assert_eq "$PRE_DB" "SELECT (to_regclass('public.x402_fee_split_settlements') IS NULL)::text" "true" "pre-upgrade settlement ledger is absent"

pg_db "$PRE_DB" <<'SQL'
CREATE TABLE rehearsal_baseline_canary (
  canary_key text PRIMARY KEY,
  canary_value text NOT NULL
);
INSERT INTO rehearsal_baseline_canary VALUES ('pre-upgrade', 'preserve-existing-schema-and-data');
SQL
PRE_DUMP="$TMP_ROOT/pre-upgrade.dump"
dump_db "$PRE_DB" "$PRE_DUMP"
echo "Created and listed a mode-0600 custom-format pre-upgrade backup."

# Restore the pre-upgrade snapshot to a new database, then use the same backup as the migration starting point.
echo "Phase 2/6: restore the pre-upgrade archive into an isolated migration target."
restore_db "$UPGRADE_DB" "$PRE_DUMP"
assert_eq "$UPGRADE_DB" "SELECT canary_value FROM rehearsal_baseline_canary WHERE canary_key='pre-upgrade'" "preserve-existing-schema-and-data" "pre-upgrade archive restores baseline canary"
assert_eq "$UPGRADE_DB" "SELECT max(created_at)::text FROM drizzle.__drizzle_migrations" "1796151720445" "restored pre-upgrade migration history matches source"

# Commit 0015 separately so the rehearsal includes a real legacy 0015 row before applying 0016/0017.
echo "Phase 3/6: apply 0015, add a legacy row, then fault-inject a 0016 index collision."
run_drizzle_migrate "$UPGRADE_DB" "$THROUGH_0015_DIR"
assert_eq "$UPGRADE_DB" "SELECT max(created_at)::text FROM drizzle.__drizzle_migrations" "1796649149128" "migration history ends at 0015 before outbox upgrade"

pg_db "$UPGRADE_DB" <<'SQL'
INSERT INTO x402_fee_split_settlements
  (fingerprint, request_hash, reservation_token, status, network, quote_id,
   payer_address, seller_address, fee_recipient_address, token_address, splitter_address,
   gross_raw, fee_bps, resource_hash, policy_hash, transaction_hash)
VALUES
  (repeat('1',64), repeat('2',64), '00000000-0000-4000-8000-000000000001', 'submitted',
   'eip155:31337', '0x'||repeat('c',64), '0x'||repeat('1',40), '0x'||repeat('2',40),
   '0x'||repeat('3',40), '0x'||repeat('4',40), '0x'||repeat('5',40),
   50000, 1000, '0x'||repeat('4',64), '0x'||repeat('5',64), '0x'||repeat('6',64));
CREATE INDEX x402_fee_split_settlements_relayer_nonce_unique
  ON x402_fee_split_settlements (status);
SQL

if ALLOW_MIGRATION_FAILURE=1 run_drizzle_migrate "$UPGRADE_DB" "$SOURCE_MIGRATIONS"; then
  echo "FAIL: migration 0016 fault injection unexpectedly succeeded." >&2
  exit 1
else
  if ! grep -Eqi 'already exists|relation.*exists' "$TMP_ROOT/drizzle-${UPGRADE_DB}.log"; then
    echo "FAIL: expected index-name collision was not the migration failure." >&2
    cat "$TMP_ROOT/drizzle-${UPGRADE_DB}.log" >&2
    exit 1
  fi
  echo "PASS: 0016 fault injection produced the expected index-name collision."
fi
assert_eq "$UPGRADE_DB" "SELECT count(*)::text FROM information_schema.columns WHERE table_schema='public' AND table_name='x402_fee_split_settlements' AND column_name IN ('outbox_version','transaction_plan','encrypted_signed_transaction')" "0" "failed 0016 transaction left no partial outbox columns"
assert_eq "$UPGRADE_DB" "SELECT count(*)::text FROM pg_constraint WHERE conrelid='public.x402_fee_split_settlements'::regclass AND conname='x402_fee_split_settlements_status_check' AND pg_get_constraintdef(oid) NOT LIKE '%prepared%'" "1" "failed 0016 transaction restored the original status check"
assert_eq "$UPGRADE_DB" "SELECT max(created_at)::text FROM drizzle.__drizzle_migrations" "1796649149128" "failed 0016/0017 transaction did not advance migration history"

pg_db "$UPGRADE_DB" -c 'DROP INDEX x402_fee_split_settlements_relayer_nonce_unique'
run_drizzle_migrate "$UPGRADE_DB" "$SOURCE_MIGRATIONS"
assert_eq "$UPGRADE_DB" "SELECT max(created_at)::text FROM drizzle.__drizzle_migrations" "1796757809000" "successful migration history ends at 0019"
assert_eq "$UPGRADE_DB" "SELECT count(*)::text FROM x402_fee_split_settlements WHERE fingerprint=repeat('1',64) AND status='submitted' AND outbox_version IS NULL AND transaction_hash='0x'||repeat('6',64)" "1" "0016 preserves legacy row identity/status/hash with NULL outbox fields"
assert_eq "$UPGRADE_DB" "SELECT count(*)::text FROM x402_fee_split_reconciliation_leases" "0" "0017 creates an initially empty lease table"

# Generate a valid AES-256-GCM v1 envelope using only a fixed, non-production fixture key; never print it or the key.
TEST_CIPHER_KEY="0x4444444444444444444444444444444444444444444444444444444444444444"
TEST_CIPHERTEXT="$(cd "$API_ROOT" && X402_REHEARSAL_TEST_KEY="$TEST_CIPHER_KEY" node --import tsx --input-type=module -e \
  'import { createSignedTransactionCipher } from "./src/x402/v2/signed-transaction-cipher.ts"; console.log(createSignedTransactionCipher(process.env.X402_REHEARSAL_TEST_KEY).encrypt("0xdeadbeef"));' \
  )"
if [[ ! "$TEST_CIPHERTEXT" =~ ^v1:[A-Za-z0-9+/]+=*$ ]]; then
  echo "Could not generate a valid synthetic v1 ciphertext envelope." >&2
  exit 1
fi

# Seed synthetic states only. The ciphertext decrypts to 0xdeadbeef, not to a real signed or broadcast transaction.
pg_db "$UPGRADE_DB" -v "prepared_cipher=$TEST_CIPHERTEXT" <<'SQL'
INSERT INTO x402_fee_split_settlements
  (fingerprint, request_hash, reservation_token, status, network, quote_id,
   payer_address, seller_address, fee_recipient_address, token_address, splitter_address,
   gross_raw, fee_bps, resource_hash, policy_hash, outbox_version,
   transaction_chain_id, relayer_address, relayer_nonce, transaction_plan,
   encrypted_signed_transaction, prepared_at, transaction_hash)
VALUES
  (repeat('3',64), repeat('4',64), '00000000-0000-4000-8000-000000000002', 'reserved',
   'eip155:31337', '0x'||repeat('c',64), '0x'||repeat('1',40), '0x'||repeat('2',40),
   '0x'||repeat('3',40), '0x'||repeat('4',40), '0x'||repeat('5',40),
   50000, 500, '0x'||repeat('4',64), '0x'||repeat('5',64), 1,
   NULL, NULL, NULL, NULL, NULL, NULL, NULL);

INSERT INTO x402_fee_split_settlements
  (fingerprint, request_hash, reservation_token, status, network, quote_id,
   payer_address, seller_address, fee_recipient_address, token_address, splitter_address,
   gross_raw, fee_bps, resource_hash, policy_hash, outbox_version,
   transaction_chain_id, relayer_address, relayer_nonce, transaction_plan,
   encrypted_signed_transaction, prepared_at, transaction_hash)
VALUES
  (repeat('5',64), repeat('6',64), '00000000-0000-4000-8000-000000000003', 'prepared',
   'eip155:31337', '0x'||repeat('c',64), '0x'||repeat('1',40), '0x'||repeat('2',40),
   '0x'||repeat('3',40), '0x'||repeat('4',40), '0x'||repeat('5',40),
   50000, 500, '0x'||repeat('4',64), '0x'||repeat('5',64), 1,
   31337, '0x'||repeat('6',40), 77,
   jsonb_build_object('chainId',31337,'relayerAddress','0x'||repeat('6',40),'nonce',77,
     'to','0x'||repeat('5',40),'value','50000','dataHash','0x'||repeat('a',64),
     'gas','250000','type','eip1559','maxFeePerGas','1000000000','maxPriorityFeePerGas','1000000'),
   :'prepared_cipher', now(), '0x'||repeat('7',64));

INSERT INTO x402_fee_split_settlements
  (fingerprint, request_hash, reservation_token, status, network, quote_id,
   payer_address, seller_address, fee_recipient_address, token_address, splitter_address,
   gross_raw, fee_bps, resource_hash, policy_hash, outbox_version,
   transaction_chain_id, relayer_address, relayer_nonce, transaction_plan,
   encrypted_signed_transaction, prepared_at, transaction_hash, submitted_at)
VALUES
  (repeat('8',64), repeat('9',64), '00000000-0000-4000-8000-000000000004', 'submitted',
   'eip155:31337', '0x'||repeat('c',64), '0x'||repeat('1',40), '0x'||repeat('2',40),
   '0x'||repeat('3',40), '0x'||repeat('4',40), '0x'||repeat('5',40),
   50000, 500, '0x'||repeat('4',64), '0x'||repeat('5',64), 1,
   31337, '0x'||repeat('6',40), 78,
   jsonb_build_object('chainId',31337,'relayerAddress','0x'||repeat('6',40),'nonce',78,
     'to','0x'||repeat('5',40),'value','50000','dataHash','0x'||repeat('b',64),
     'gas','250000','type','eip1559'),
   :'prepared_cipher', now(), '0x'||repeat('8',64), now());

INSERT INTO x402_fee_split_settlements
  (fingerprint, request_hash, reservation_token, status, network, quote_id,
   payer_address, seller_address, fee_recipient_address, token_address, splitter_address,
   gross_raw, fee_bps, resource_hash, policy_hash, outbox_version,
   transaction_chain_id, relayer_address, relayer_nonce, transaction_plan,
   encrypted_signed_transaction, prepared_at, transaction_hash, result)
VALUES
  (repeat('9',64), repeat('a',64), '00000000-0000-4000-8000-000000000005', 'unknown',
   'eip155:31337', '0x'||repeat('c',64), '0x'||repeat('1',40), '0x'||repeat('2',40),
   '0x'||repeat('3',40), '0x'||repeat('4',40), '0x'||repeat('5',40),
   50000, 500, '0x'||repeat('4',64), '0x'||repeat('5',64), 1,
   31337, '0x'||repeat('6',40), 79,
   jsonb_build_object('chainId',31337,'relayerAddress','0x'||repeat('6',40),'nonce',79,
     'to','0x'||repeat('5',40),'value','50000','dataHash','0x'||repeat('c',64),
     'gas','250000','type','eip1559'),
   :'prepared_cipher', now(), '0x'||repeat('9',64),
   jsonb_build_object('success',false,'network','eip155:31337','errorReason','provider_error'));

INSERT INTO x402_fee_split_settlements
  (fingerprint, request_hash, reservation_token, status, network, quote_id,
   payer_address, seller_address, fee_recipient_address, token_address, splitter_address,
   gross_raw, fee_bps, resource_hash, policy_hash, outbox_version,
   transaction_chain_id, relayer_address, relayer_nonce, transaction_plan,
   transaction_hash, receipt_block_number, receipt_block_hash, result, submitted_at, completed_at)
VALUES
  (repeat('b',64), repeat('c',64), '00000000-0000-4000-8000-000000000006', 'confirmed',
   'eip155:31337', '0x'||repeat('c',64), '0x'||repeat('1',40), '0x'||repeat('2',40),
   '0x'||repeat('3',40), '0x'||repeat('4',40), '0x'||repeat('5',40),
   50000, 500, '0x'||repeat('4',64), '0x'||repeat('5',64), 1,
   31337, '0x'||repeat('6',40), 80,
   jsonb_build_object('chainId',31337,'relayerAddress','0x'||repeat('6',40),'nonce',80,
     'to','0x'||repeat('5',40),'value','50000','dataHash','0x'||repeat('d',64),
     'gas','250000','type','eip1559'),
   '0x'||repeat('a',64), 12345, '0x'||repeat('e',64),
   jsonb_build_object('success',true,'network','eip155:31337','transaction','0x'||repeat('a',64),'amount','50000'),
   now(), now());

UPDATE x402_fee_split_settlements
   SET gas_cost_raw = 250000000000000,
       total_fee_reserve_raw = 450000000000000,
       transaction_plan = transaction_plan || jsonb_build_object(
         'l1FeeReserveWei','100000000000000',
         'operatorFeeReserveWei','100000000000000',
         'totalFeeReserveWei','450000000000000')
 WHERE fingerprint = repeat('5',64);

UPDATE x402_fee_split_settlements
   SET actual_l2_fee_raw = 10000000000000,
       actual_l1_fee_raw = 2000000000000,
       actual_operator_fee_raw = 1000000000000,
       actual_total_fee_raw = 13000000000000
 WHERE fingerprint = repeat('b',64);

INSERT INTO x402_fee_split_reconciliation_leases
  (lease_key, owner_token, lease_expires_at, updated_at)
VALUES
  ('global', '00000000-0000-4000-8000-000000000099', now() + interval '10 minutes', now());
SQL

echo "Phase 4/6: validate migrated schema and take the post-upgrade archive."
assert_eq "$UPGRADE_DB" "SELECT count(*)::text FROM x402_fee_split_settlements" "6" "synthetic ledger contains legacy, reserved, prepared, submitted, unknown, confirmed rows"
assert_eq "$UPGRADE_DB" "SELECT count(*)::text FROM x402_fee_split_settlements WHERE fingerprint=repeat('1',64) AND status='submitted' AND outbox_version IS NULL" "1" "legacy row remains recognizable as pre-outbox"
assert_eq "$UPGRADE_DB" "SELECT count(*)::text FROM pg_indexes WHERE schemaname='public' AND indexname IN ('x402_fee_split_settlements_pkey','x402_fee_split_settlements_fingerprint_unique','x402_fee_split_settlements_tx_hash_unique','x402_fee_split_settlements_status_updated_idx','x402_fee_split_settlements_relayer_nonce_unique','x402_fee_split_settlements_relayer_active_idx','x402_fee_split_settlements_network_created_idx')" "7" "all seven settlement indexes exist"
assert_eq "$UPGRADE_DB" "SELECT count(*)::text FROM pg_constraint WHERE conrelid='public.x402_fee_split_settlements'::regclass AND contype='c' AND convalidated" "12" "all twelve settlement CHECK constraints are validated"
assert_eq "$UPGRADE_DB" "SELECT count(*)::text FROM information_schema.columns WHERE table_schema='public' AND table_name='x402_fee_split_settlements' AND column_name='gas_cost_raw'" "1" "0018 persisted gas-cost column is present"
assert_eq "$UPGRADE_DB" "SELECT count(*)::text FROM information_schema.columns WHERE table_schema='public' AND table_name='x402_fee_split_settlements' AND column_name IN ('total_fee_reserve_raw','actual_l2_fee_raw','actual_l1_fee_raw','actual_operator_fee_raw','actual_total_fee_raw')" "5" "0019 reserve and actual fee columns are present"
assert_eq "$UPGRADE_DB" "SELECT total_fee_reserve_raw::text||'|'||(transaction_plan->>'totalFeeReserveWei') FROM x402_fee_split_settlements WHERE fingerprint=repeat('5',64)" "450000000000000|450000000000000" "0019 prepared outbox reserve matches its signed plan"
assert_eq "$UPGRADE_DB" "SELECT actual_l2_fee_raw::text||'|'||actual_l1_fee_raw::text||'|'||actual_operator_fee_raw::text||'|'||actual_total_fee_raw::text FROM x402_fee_split_settlements WHERE fingerprint=repeat('b',64)" "10000000000000|2000000000000|1000000000000|13000000000000" "0019 actual fee components sum to recorded total"
assert_eq "$UPGRADE_DB" "SELECT count(*)::text FROM pg_constraint WHERE conrelid='public.x402_fee_split_reconciliation_leases'::regclass AND conname='x402_fee_split_reconciliation_leases_singleton_key_check' AND convalidated" "1" "lease singleton constraint is present and validated"
assert_eq "$UPGRADE_DB" "SELECT lease_key||'|'||owner_token::text||'|'||(lease_expires_at>now())::text FROM x402_fee_split_reconciliation_leases" "global|00000000-0000-4000-8000-000000000099|true" "synthetic unexpired singleton lease exists before backup"

POST_DUMP="$TMP_ROOT/post-upgrade.dump"
dump_db "$UPGRADE_DB" "$POST_DUMP"
echo "Created and listed a mode-0600 custom-format post-upgrade backup."

restore_db "$POST_RESTORE_DB" "$POST_DUMP"
echo "Phase 5/6: restore the post-upgrade archive and verify schema, history, indexes, constraints, and data."
assert_eq "$POST_RESTORE_DB" "SELECT count(*)::text FROM x402_fee_split_settlements" "6" "post-upgrade restore preserves all ledger rows"
assert_eq "$POST_RESTORE_DB" "SELECT status||'|'||coalesce(outbox_version::text,'NULL')||'|'||transaction_hash FROM x402_fee_split_settlements WHERE fingerprint=repeat('1',64)" "submitted|NULL|0x$(printf '6%.0s' {1..64})" "post-upgrade restore preserves legacy status/hash/null outbox version"
assert_eq "$POST_RESTORE_DB" "SELECT status||'|'||transaction_hash||'|'||relayer_nonce::text||'|'||(encrypted_signed_transaction IS NOT NULL)::text||'|'||(transaction_plan->>'nonce') FROM x402_fee_split_settlements WHERE fingerprint=repeat('5',64)" "prepared|0x$(printf '7%.0s' {1..64})|77|true|77" "post-upgrade restore preserves prepared hash, nonce, plan, and ciphertext field"
assert_eq "$POST_RESTORE_DB" "SELECT count(*)::text FROM pg_indexes WHERE schemaname='public' AND indexname IN ('x402_fee_split_settlements_pkey','x402_fee_split_settlements_fingerprint_unique','x402_fee_split_settlements_tx_hash_unique','x402_fee_split_settlements_status_updated_idx','x402_fee_split_settlements_relayer_nonce_unique','x402_fee_split_settlements_relayer_active_idx','x402_fee_split_settlements_network_created_idx')" "7" "post-upgrade restore preserves all seven settlement indexes"
assert_eq "$POST_RESTORE_DB" "SELECT count(*)::text FROM pg_constraint WHERE conrelid='public.x402_fee_split_settlements'::regclass AND contype='c' AND convalidated" "12" "post-upgrade restore preserves all validated settlement checks"
assert_eq "$POST_RESTORE_DB" "SELECT count(*)::text FROM information_schema.columns WHERE table_schema='public' AND table_name='x402_fee_split_settlements' AND column_name='gas_cost_raw'" "1" "post-upgrade restore preserves the 0018 gas-cost column"
assert_eq "$POST_RESTORE_DB" "SELECT count(*)::text FROM information_schema.columns WHERE table_schema='public' AND table_name='x402_fee_split_settlements' AND column_name IN ('total_fee_reserve_raw','actual_l2_fee_raw','actual_l1_fee_raw','actual_operator_fee_raw','actual_total_fee_raw')" "5" "post-upgrade restore preserves all 0019 fee columns"
assert_eq "$POST_RESTORE_DB" "SELECT total_fee_reserve_raw::text||'|'||(transaction_plan->>'totalFeeReserveWei') FROM x402_fee_split_settlements WHERE fingerprint=repeat('5',64)" "450000000000000|450000000000000" "post-upgrade restore preserves prepared all-in reserve"
assert_eq "$POST_RESTORE_DB" "SELECT actual_l2_fee_raw::text||'|'||actual_l1_fee_raw::text||'|'||actual_operator_fee_raw::text||'|'||actual_total_fee_raw::text FROM x402_fee_split_settlements WHERE fingerprint=repeat('b',64)" "10000000000000|2000000000000|1000000000000|13000000000000" "post-upgrade restore preserves actual fee components"
assert_eq "$POST_RESTORE_DB" "SELECT count(*)::text FROM drizzle.__drizzle_migrations" "20" "post-upgrade restore preserves all 20 Drizzle migration-history rows"
assert_eq "$POST_RESTORE_DB" "SELECT max(created_at)::text FROM drizzle.__drizzle_migrations" "1796757809000" "post-upgrade restore migration history agrees with schema head 0019"
assert_eq "$POST_RESTORE_DB" "SELECT lease_key||'|'||owner_token::text||'|'||(lease_expires_at>now())::text FROM x402_fee_split_reconciliation_leases" "global|00000000-0000-4000-8000-000000000099|true" "post-upgrade restore preserves lease owner and unexpired expiry"

RESTORED_CIPHERTEXT="$(pg_db "$POST_RESTORE_DB" -Atc "SELECT encrypted_signed_transaction FROM x402_fee_split_settlements WHERE fingerprint=repeat('5',64)" | tr -d '\r')"
if [[ "$RESTORED_CIPHERTEXT" != "$TEST_CIPHERTEXT" ]]; then
  echo "FAIL: restored ciphertext differs from the generated test envelope." >&2
  exit 1
fi
(cd "$API_ROOT" && X402_REHEARSAL_TEST_KEY="$TEST_CIPHER_KEY" X402_REHEARSAL_TEST_CIPHERTEXT="$RESTORED_CIPHERTEXT" \
  node --import tsx --input-type=module -e \
  'import { createSignedTransactionCipher } from "./src/x402/v2/signed-transaction-cipher.ts"; const got = createSignedTransactionCipher(process.env.X402_REHEARSAL_TEST_KEY).decrypt(process.env.X402_REHEARSAL_TEST_CIPHERTEXT); if (got !== "0xdeadbeef") process.exit(2); console.log("PASS: restored synthetic AES-256-GCM envelope decrypts to the expected fixture bytes.");')

# Check that restored unique indexes still reject reuse of the same relayer nonce.
pg_db "$POST_RESTORE_DB" <<'SQL'
DO $$
BEGIN
  BEGIN
    INSERT INTO x402_fee_split_settlements
      (fingerprint, request_hash, reservation_token, status, network, quote_id,
       payer_address, seller_address, fee_recipient_address, token_address, splitter_address,
       gross_raw, fee_bps, resource_hash, policy_hash, outbox_version,
       transaction_chain_id, relayer_address, relayer_nonce)
    VALUES
      (repeat('d',64), repeat('e',64), '00000000-0000-4000-8000-000000000007', 'reserved',
       'eip155:31337', '0x'||repeat('c',64), '0x'||repeat('1',40), '0x'||repeat('2',40),
       '0x'||repeat('3',40), '0x'||repeat('4',40), '0x'||repeat('5',40),
       50000, 500, '0x'||repeat('4',64), '0x'||repeat('5',64), 1,
       31337, '0x'||repeat('6',40), 77);
    RAISE EXCEPTION 'duplicate relayer nonce unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END $$;
SQL
assert_eq "$POST_RESTORE_DB" "SELECT count(*)::text FROM x402_fee_split_settlements" "6" "restored unique nonce index rejects duplicate relayer nonce without adding a row"

# Restore the older snapshot only into a separate throwaway database: this demonstrates the rollback boundary
# without deleting or rewinding the upgraded source or its post-backup ledger.
restore_db "$ROLLBACK_RESTORE_DB" "$PRE_DUMP"
echo "Phase 6/6: prove pre-upgrade snapshot restore is possible, and explicitly detect its data-loss boundary."
assert_eq "$ROLLBACK_RESTORE_DB" "SELECT canary_value FROM rehearsal_baseline_canary WHERE canary_key='pre-upgrade'" "preserve-existing-schema-and-data" "pre-upgrade rollback restore preserves baseline canary"
assert_eq "$ROLLBACK_RESTORE_DB" "SELECT (to_regclass('public.x402_fee_split_settlements') IS NULL)::text" "true" "pre-upgrade rollback restore intentionally has no new settlement ledger"
assert_eq "$ROLLBACK_RESTORE_DB" "SELECT (to_regclass('public.x402_fee_split_reconciliation_leases') IS NULL)::text" "true" "pre-upgrade rollback restore intentionally has no lease table"
assert_eq "$ROLLBACK_RESTORE_DB" "SELECT max(created_at)::text FROM drizzle.__drizzle_migrations" "1796151720445" "pre-upgrade rollback restore returns migration history to 0013"
echo "WARNING: that pre-upgrade restore omits all post-snapshot settlement/outbox state; it is not a safe rollback after any post-snapshot fee-split activity."
echo "PASS: rehearsal completed. Only the temporary 127.0.0.1 PostgreSQL cluster was used; cleanup removes its databases, archives, logs, and cluster."
