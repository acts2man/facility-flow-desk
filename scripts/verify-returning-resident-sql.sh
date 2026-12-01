#!/usr/bin/env bash
# TKT-01067 proof on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-returning-resident-sql.sh      (PostgreSQL refuses to run as root: use a normal user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/returning_resident"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55511}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/00_fixture.sql" >/dev/null
# The REAL functions under test, from their committed migrations - reactivation and the duplicate matcher are not stubbed.
run -d t -q -f "$REPO/supabase/migrations/20260723182227_reactivate_resident_rpcs.sql" >/dev/null
run -d t -q -f "$REPO/supabase/migrations/20261029132630_duplicate_person_check.sql" >/dev/null
run -d t -q -f "$REPO"/supabase/migrations/*_returning_resident_conversion.sql >/dev/null
# The reconciliation, applied in REPLAY ORDER: after the 2026-07-23 file that creates the 8-argument version, so the
# proof really exercises the overload collision this removes.
run -d t -q -f "$REPO"/supabase/migrations/*_reactivate_resident_reconcile_with_live.sql >/dev/null
run -d t -f "$T/01_proof.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
run -d t -f "$T/02_reconcile_proof.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
# The finance gate on suggest_billing_rate, applied after the reconciliation that revoked its anon grant. Its
# dependency (has_finance_access) and the seats it judges go in first - see that file's header.
run -d t -q -f "$T/03a_finance_access_fixture.sql" >/dev/null
run -d t -q -f "$REPO"/supabase/migrations/*_suggest_billing_rate_finance_gate.sql >/dev/null
run -d t -f "$T/03_suggest_billing_rate_gate.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 80 ] || { echo "FAIL: fewer than 80 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"
