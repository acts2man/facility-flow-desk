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
MIGRATION2="$REPO/supabase/migrations/20270103193100_labor_check_clearer_refusals.sql"
MIGRATION3="$REPO/supabase/migrations/20270103235800_labor_check_any_payment_method.sql"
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
check 'public.record_labor_check(uuid,uuid,text,date,numeric,date,date,boolean)' 1d727ff5effd1a76ab9dacb74137776d
run -q -f "$MIGRATION2" >/dev/null
run -q -f "$MIGRATION2" >/dev/null
echo "   ✓ clearer-refusals migration applied twice without error"
check 'public.record_labor_check(uuid,uuid,text,date,numeric,date,date,boolean)' 8b68e6de16631f69e5922bd4cfbf955f
run -q -f "$MIGRATION3" >/dev/null
run -q -f "$MIGRATION3" >/dev/null
echo "   ✓ any-payment-method migration applied twice without error"
run -qtA -c "select 'core execute by authenticated: '||has_function_privilege('authenticated','public._record_contractor_payment_core(uuid,text,date,date,date,text,text,uuid,numeric,uuid[],uuid,numeric,text,text,text,boolean,boolean)','execute')"
run -qtA -c "select 'core execute by service_role: '||has_function_privilege('service_role','public._record_contractor_payment_core(uuid,text,date,date,date,text,text,uuid,numeric,uuid[],uuid,numeric,text,text,text,boolean,boolean)','execute')"
run -qtA -c "select 'void core execute by authenticated: '||has_function_privilege('authenticated','public._void_contractor_payment_core(uuid,text,boolean)','execute')"
run -qtA -c "select 'record_labor_check execute by anon: '||has_function_privilege('anon','public.record_labor_check(uuid,uuid,text,date,numeric,date,date,boolean)','execute')"

echo "→ cases"
run -f "$T/02_scenario.sql" 2>&1 | grep -v '^SET$\|^RESET$\|^INSERT\|^UPDATE\|^CREATE\|^DELETE\|^$'

echo
echo "=== case 12: two saves of the same check number at the same moment (W9 and W10, check 9900) ==="
lc() { # $1 vendor  $2 sleep seconds after the call
  run -qtA <<SQL
set role authenticated;
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-000000000001', false);
begin;
select '$1: ' || (public.record_labor_check('$1', 'b0000000-0000-0000-0000-00000000000a', '9900', '2026-12-30', 200, '2026-12-12', '2026-12-25', false))::text;
select pg_sleep($2);
commit;
SQL
}
lc d0000000-0000-0000-0000-000000000009 3 > "$WORK/c1.txt" 2>&1 &
P1=$!
sleep 1
lc d0000000-0000-0000-0000-000000000010 0 > "$WORK/c2.txt" 2>&1
wait $P1
grep -v '^$\|^SET$\|^BEGIN$\|^COMMIT$\|^[a-f0-9-]*$' "$WORK/c1.txt" "$WORK/c2.txt" | sed 's#^.*/c\([12]\).txt:#session \1: #'
run -qtA -c "select 'non-void checks numbered 9900 on bank A: ' || count(*) from check_register where check_number = '9900' and status <> 'void'"

