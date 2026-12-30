#!/usr/bin/env bash
# Prove 20261231183100_labor_check_from_check_register against a throwaway
# PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-labor-check-register-sql.sh
#
# 1. fixture: live column lists, the four money functions VERBATIM from
#    production (md5-checked against the text production runs, 2026-12-30)
# 2. the migration, twice (it must be safe to re-run)
# 3. every case, with every row and total printed
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55447}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/labor_check_register"
MIGRATION="$REPO/supabase/migrations/20261231183100_labor_check_from_check_register.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55447}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
check() {
  local got; got="$(run -qtA -c "select md5(pg_get_functiondef('$1'::regprocedure))")"
  if [ "$got" != "$2" ]; then echo "   ✗ $1 differs from production (md5 $got, expected $2)" >&2; exit 1; fi
  echo "   ✓ $1 is the production text ($2)"
}

echo "→ fixture"
run -q -f "$T/01_fixture.sql" >/dev/null
for f in f_record f_void f_preview; do run -q -f "$T/$f.sql" >/dev/null; done
check 'public.record_contractor_payment(uuid,text,date,date,date,text,text,uuid,numeric,uuid[],uuid,numeric,text,text,text,boolean,boolean)' 009c62d8dcc13259bef1aeeb63b134ec
check 'public.void_contractor_payment(uuid,text,boolean)' 88fe2c5c8e32b68ea4451bbd6b8b2df5
check 'public.get_period_payout_preview(date,date)' 930473b592d88c8fabfc1754781526de

echo "→ migration (applied twice)"
run -q -f "$MIGRATION" >/dev/null
run -q -f "$MIGRATION" >/dev/null
echo "   ✓ applied twice without error"
run -qtA -c "select 'core execute by authenticated: '||has_function_privilege('authenticated','public._record_contractor_payment_core(uuid,text,date,date,date,text,text,uuid,numeric,uuid[],uuid,numeric,text,text,text,boolean,boolean)','execute')"
run -qtA -c "select 'core execute by service_role: '||has_function_privilege('service_role','public._record_contractor_payment_core(uuid,text,date,date,date,text,text,uuid,numeric,uuid[],uuid,numeric,text,text,text,boolean,boolean)','execute')"
run -qtA -c "select 'void core execute by authenticated: '||has_function_privilege('authenticated','public._void_contractor_payment_core(uuid,text,boolean)','execute')"
run -qtA -c "select 'record_labor_check execute by anon: '||has_function_privilege('anon','public.record_labor_check(uuid,uuid,text,date,numeric,date,date,boolean)','execute')"

echo "→ cases"
run -f "$T/02_scenario.sql" 2>&1 | grep -v '^SET$\|^RESET$\|^INSERT\|^UPDATE\|^CREATE\|^DELETE\|^$'
