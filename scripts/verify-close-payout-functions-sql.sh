#!/usr/bin/env bash
# Prove 20261012133157_close_open_payout_functions against a throwaway
# PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-close-payout-functions-sql.sh
#
# Order:
#   1. fixture: roles, auth.uid(), the live role chain, minimal tables, money,
#      and the nine functions VERBATIM from production (md5-checked: the
#      harness stops if any text is not the text production runs)
#   2. the "before" picture: every login, no-user and anon reach the pay data
#   3. the migration (each function md5-checked again afterwards)
#   4. the "after" proof: four roles and no-user get 0 rows / 42501, the
#      payroll tier gets the identical results, anon refused, the cron and
#      service-role paths of the two alert checks still run, grants and shape
#
# Requires a local PostgreSQL 15+ (`initdb`, `pg_ctl`, `psql`).
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55441}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/close_payout_functions"
MIGRATION="$REPO/supabase/migrations/20261012133157_close_open_payout_functions.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55441}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
quiet() { grep -v '^INSERT\|^UPDATE\|^SET\|^CREATE\|^COMMENT\|^GRANT\|^REVOKE\|^RESET\|^DO$\|^$' || true; }
check() {
  local got
  got="$(run -qtA -c "select md5(pg_get_functiondef('$1'::regprocedure))")"
  if [ "$got" != "$2" ]; then
    echo "   ✗ $1 differs from the $3 text (md5 $got, expected $2)" >&2
    exit 1
  fi
  echo "   ✓ $1 matches the $3 text ($2)"
}

echo "→ fixture + the nine functions verbatim from production (2026-10-12)"
run -q -f "$T/01_fixture.sql" >/dev/null
check 'public.get_staff_payout_entries(uuid)'                                b2b593e0c07c4f27ac1285964f156669 production
check 'public.get_staff_payment_history(uuid)'                               a04591eddc5a69babad72bb8ff543ece production
check 'public.payout_adjustment_lines(uuid,uuid,text)'                       cd75e5b62147f0f2219c799b0f91e094 production
check 'public.payout_adjustment_lines_by_ids(uuid[])'                        b4abd26bcc8e96b1e4e07ef7bb30a465 production
check 'public.payout_rate_at_home()'                                         311563df396cd261904692e24315821b production
check 'public.get_payout_runs(date,date)'                                    6ff7dd4e924cf67bc3a101444c624a3f production
check 'public.check_ach_enrollment_gaps(boolean)'                            9b69ab0447554d3c2ff6640f5e29986b production
check 'public.check_unbacked_paid_timecards(boolean,boolean)'                e06abd65dbe4560d988f83527e724cf8 production
check 'public.generate_disbursement_batch(date,date,text,boolean,boolean)'   97c5cda80121b433f4de5f24d70241e8 production
run -q -f "$T/02_probe.sql" >/dev/null

echo "→ before the migration"
run -f "$T/03_before.sql" 2>&1 | quiet

echo "→ $(basename "$MIGRATION")"
run -q -f "$MIGRATION" >/dev/null
while read -r sig md5; do
  case "$sig" in ""|\#*) continue ;; esac
  check "$sig" "$md5" migration
done < "$T/after_md5.txt"

echo "→ after the migration"
run -f "$T/04_after.sql" 2>&1 | quiet
