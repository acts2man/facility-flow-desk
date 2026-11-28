#!/usr/bin/env bash
# Prove the billing-table write gate on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-billing-rls-sql.sh      (PostgreSQL refuses to run as root: use a normal user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/billing_rls"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55523}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/00_fixture.sql" >/dev/null
run -d t -q -f "$REPO"/supabase/migrations/*_billing_tables_write_gate.sql >/dev/null
run -d t -f "$T/01_write_gate.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee "$WORK/out.txt"
# Then the limited-read interface on top of it (20261123034500).
run -d t -q -f "$REPO"/supabase/migrations/*_billing_profile_limited_read.sql >/dev/null
run -d t -f "$T/02_read_gate.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
# Then the invoice limited-read interface (20261123041500).
run -d t -q -f "$REPO"/supabase/migrations/*_accounting_invoice_limited_read.sql >/dev/null
run -d t -f "$T/03_invoice_read_gate.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 90 ] || { echo "FAIL: fewer than 90 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"
