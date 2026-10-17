#!/usr/bin/env bash
# Run the loan migrations and their behavioural proof against a throwaway
# PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-loan-sql.sh
#
# Requires a local PostgreSQL 15+ (`initdb`, `pg_ctl`, `psql`). The cluster is
# created under a temporary directory and removed on exit.
set -euo pipefail

# Debian/Ubuntu keep the server binaries out of PATH.
for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55432}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture"
run -q -f "$REPO/supabase/tests/loans/01_fixture.sql" >/dev/null
echo "→ live function definitions (verbatim from production)"
run -q -f "$REPO/supabase/tests/loans/00_live_functions.sql" >/dev/null

for m in 20260905140000_staff_loan_lifecycle \
         20260905140100_staff_loan_operations \
         20260905140200_loan_deduction_caps; do
  echo "→ $m"
  run -q -f "$REPO/supabase/migrations/$m.sql" >/dev/null
done

echo "→ behaviour"
run -f "$REPO/supabase/tests/loans/02_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^$'

# Worker advances closed to the can_run_payout() tier (RLS + read-function
# checks), proven as the `authenticated` role against the real role chain.
echo "→ 20261012010553_rls_staff_loan_advances"
run -q -f "$REPO/supabase/migrations/20261012010553_rls_staff_loan_advances.sql" >/dev/null
echo "→ RLS behaviour"
run -f "$REPO/supabase/tests/loans/03_rls.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^GRANT\|^CREATE\|^SELECT [0-9]\|^RESET\|^$'

# Part 2 of 20261012013412: the advances write gate (assert_loan_write_access)
# moves to can_run_payout(). The same migration also carries Part 1
# (get_outstanding_payouts), whose SQL body reads tables this loan fixture does
# not have; it is never called here, so body checking is turned off for the
# load only.
echo "→ 20261012013412_outstanding_payouts_role_check (Part 2: advances write gate)"
PGOPTIONS="-c check_function_bodies=off" \
  run -q -f "$REPO/supabase/migrations/20261012013412_outstanding_payouts_role_check.sql" >/dev/null
echo "→ write-gate behaviour"
run -f "$REPO/supabase/tests/loans/04_write_gate.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^GRANT\|^CREATE\|^SELECT [0-9]\|^RESET\|^DO$\|^$'
