#!/usr/bin/env bash
# Prove supabase/migrations/*_rls_ops_safe_now.sql on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-rls-ops-sql.sh      (PostgreSQL refuses to run as root: use a normal user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/rls_ops_safe_now"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55531}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/00_fixture.sql" >/dev/null
run -d t -f "$T/01_before.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee "$WORK/out.txt"
run -d t -q -f "$REPO"/supabase/migrations/*_rls_ops_safe_now.sql >/dev/null
run -d t -f "$T/02_after.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
# the one-step undo must also run clean, and must put the starting point back
run -d t -q -f "$REPO"/supabase/rollbacks/*_rollback_rls_ops_safe_now.sql >/dev/null
run -d t -f "$T/01_before.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | sed 's/^/ROLLED BACK: /' | tee -a "$WORK/out.txt"
run -d t -tA -c "select has_function_privilege('anon','public.guard_payment_not_income_coded()','execute')" | grep -qx t \
  && echo "ROLLED BACK: PASS the guard function has its open execute rights back" | tee -a "$WORK/out.txt" \
  || { echo "FAIL rollback did not restore the guard function's execute rights" | tee -a "$WORK/out.txt"; }
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 30 ] || { echo "FAIL: fewer than 30 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"
