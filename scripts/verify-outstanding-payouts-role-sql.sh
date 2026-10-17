#!/usr/bin/env bash
# Prove 20261012013412_outstanding_payouts_role_check against a throwaway
# PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-outstanding-payouts-role-sql.sh
#
# Order:
#   1. the payout_rate fixture (live table shapes + rows) and the migration that
#      created public.payout_rate_at_home, which the live function reads
#   2. get_outstanding_payouts VERBATIM from production, md5-checked: the harness
#      stops if the text is not the text production runs
#   3. the "before" picture: every login gets the same rows (the leak)
#   4. the migration
#   5. the "after" proof: three roles get 0 rows, the payroll tier gets the
#      identical result set, shape and grants unchanged
#
# Requires a local PostgreSQL 15+ (`initdb`, `pg_ctl`, `psql`). The cluster is
# created under a temporary directory and removed on exit.
set -euo pipefail

# initdb refuses to run as root. In a container that is root by default,
# re-run as `nobody` with a scratch directory it can write to.
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55436}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

# Debian/Ubuntu keep the server binaries out of PATH.
for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/outstanding_payouts_role"
R="$REPO/supabase/tests/payout_rate"
MIGRATION="$REPO/supabase/migrations/20261012013412_outstanding_payouts_role_check.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55436}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

# UTF8, like production (the payout_rate migration's length arithmetic needs it).
initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
quiet() { grep -v '^INSERT\|^UPDATE\|^SET\|^CREATE\|^COMMENT\|^GRANT\|^REVOKE\|^NOTIFY\|^RESET\|^DO$\|^$' || true; }

echo "→ fixture (payout_rate) + payout_rate_at_home"
run -q -f "$R/01_fixture.sql" >/dev/null
run -q -f "$R/00a_live_get_outstanding_payouts.sql" >/dev/null
run -q -f "$R/00b_live_get_period_payout_preview.sql" >/dev/null
run -q -f "$REPO/supabase/migrations/20260919063500_payout_rate_resolution_shared_definition.sql" >/dev/null 2>&1

echo "→ live get_outstanding_payouts (verbatim from production, 2026-10-12)"
run -q -f "$T/00_live_get_outstanding_payouts.sql" >/dev/null
check() {
  local got
  got="$(run -qtA -c "select md5(pg_get_functiondef('$1'::regprocedure))")"
  if [ "$got" != "$2" ]; then
    echo "   ✗ $1 differs from the ${3:-production} text (md5 $got, expected $2)" >&2
    exit 1
  fi
  echo "   ✓ $1 matches the ${3:-production} text ($2)"
}
check 'public.get_outstanding_payouts(text,uuid)' 0b7c9b97f83612e5eb6170a4f3b7bf53

echo "→ before the migration"
run -f "$T/01_before.sql" 2>&1 | quiet

echo "→ $(basename "$MIGRATION")"
run -q -f "$MIGRATION" >/dev/null
check 'public.get_outstanding_payouts(text,uuid)' c55e20ed310863a1bab3729997b3d74f migration
check 'public.assert_loan_write_access()' 08dcff4eac8415db7a9de2acd27e0f05 migration

echo "→ after the migration"
run -f "$T/02_after.sql" 2>&1 | quiet
