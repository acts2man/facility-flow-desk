#!/usr/bin/env bash
# Prove the money-RPC caller gate (20261212180000) on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   runuser -u postgres -- bash scripts/verify-money-rpc-gate-sql.sh      (PostgreSQL refuses to run as root)
# Order: fixture -> migration -> client probes (as `authenticator`, real anon / authenticated / service_role) -> postgres
# (cron) probes + body checksums -> rollback -> pre-change behaviour back. Any FAIL or ERROR fails the script.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/money_rpc_gate"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55531}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { local u="$1"; shift; psql -h "$WORK/run" -p "$PORT" -U "$u" -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
OUT="$WORK/out.txt"; : > "$OUT"
run postgres -d t -q -f "$T/00_fixture.sql" >/dev/null
run postgres -d t -q -f "${MIGRATION:-$REPO/supabase/migrations/20261212180000_money_rpc_caller_gate.sql}" >/dev/null
run authenticator -d t -f "$T/01_after_migration.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$OUT"
run postgres -d t -f "$T/02_postgres_session.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$OUT"
run postgres -d t -q -f "$REPO/supabase/rollbacks/20261212180000_rollback_money_rpc_caller_gate.sql" >/dev/null
run authenticator -d t -f "$T/03_after_rollback.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$OUT"
# the migration is idempotent only as a whole transaction: applying it again after a rollback must work too
run postgres -d t -q -f "${MIGRATION:-$REPO/supabase/migrations/20261212180000_money_rpc_caller_gate.sql}" >/dev/null && echo "PASS migration re-applies after rollback" | tee -a "$OUT"
! grep -qE 'FAIL|ERROR' "$OUT" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$OUT")" -ge 150 ] || { echo "FAIL: fewer than 150 PASS lines ($(grep -c PASS "$OUT"))"; exit 1; }
echo "ALL PROOFS PASSED ($(grep -c PASS "$OUT") checks)"
