#!/usr/bin/env bash
# Prove the user_facility_access write gate (and its rollback) on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-user-facility-access-write-gate-sql.sh     (PostgreSQL refuses to run as root: use a normal user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/user_facility_access_write_gate"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55541}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/00_fixture.sql" >/dev/null
cd "$REPO"
# The proof reads the migration and the rollback itself (\i), so what is tested is the committed files.
MIG="$(ls "$REPO"/supabase/migrations/*_user_facility_access_write_gate.sql)"
RB="$(ls "$REPO"/supabase/rollbacks/*_rollback_user_facility_access_write_gate.sql)"
run -d t -v mig="$MIG" -v rb="$RB" -f "$T/01_write_gate.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 50 ] || { echo "FAIL: fewer than 50 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"
