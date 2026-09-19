#!/usr/bin/env bash
# Prove the shared pay-rate definition against a throwaway PostgreSQL cluster.
# Nothing here touches the live database.
#
#   ./scripts/verify-payout-rate-sql.sh
#
# Order:
#   1. the fixture (live table shapes + the scenario rows)
#   2. get_outstanding_payouts and get_period_payout_preview VERBATIM from
#      production, and their checksums re-computed here — the harness stops if
#      the text is not the text production runs, because the "before" proof is
#      worthless against anything else and the migration's asserted surgery is
#      written against those exact bytes
#   3. the "before" proof: the reported regression — a rate entered only on a
#      role assignment prices on Outstanding and reads as "missing" on the
#      preview — plus the fan-out the fix must not reintroduce
#   4. the migration
#   5. the behaviour proof
#
# Requires a local PostgreSQL 15+ (`initdb`, `pg_ctl`, `psql`). The cluster is
# created under a temporary directory and removed on exit.
set -euo pipefail

# initdb refuses to run as root. In a container that is root by default,
# re-run as `nobody` with a scratch directory it can write to.
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55435}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

# Debian/Ubuntu keep the server binaries out of PATH.
for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/payout_rate"
MIGRATION="$REPO/supabase/migrations/20260919063500_payout_rate_resolution_shared_definition.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55435}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

# UTF8, like production. This matters: the migration asserts that each
# substitution moved the definition length by exactly the substitution
# arithmetic, and length() counts CHARACTERS in UTF8 but BYTES in the
# SQL_ASCII cluster initdb would default to under locale C. The function
# bodies contain multibyte characters, so only a UTF8 cluster exercises the
# arithmetic production will run.
initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
quiet() { grep -v '^INSERT\|^UPDATE\|^SET\|^CREATE\|^COMMENT\|^GRANT\|^REVOKE\|^NOTIFY\|^DO$\|^$' || true; }

echo "→ fixture"
run -q -f "$T/01_fixture.sql" >/dev/null

echo "→ live function definitions (verbatim from production)"
run -q -f "$T/00a_live_get_outstanding_payouts.sql" >/dev/null
run -q -f "$T/00b_live_get_period_payout_preview.sql" >/dev/null
check() {
  local got
  got="$(run -qtA -c "select md5(pg_get_functiondef('$1'::regprocedure))")"
  if [ "$got" != "$2" ]; then
    echo "   ✗ $1 differs from the production text (md5 $got, expected $2)" >&2
    exit 1
  fi
  echo "   ✓ $1 matches production ($2)"
}
check 'public.get_outstanding_payouts(text,uuid)' 7db1a6fe58bb3dcb2a03f9072bce7c61
check 'public.get_period_payout_preview(date,date)' 7568bbd936f24cf2a2de0d6ab687cfc8

echo "→ before the migration"
run -f "$T/02_before_migration.sql" 2>&1 | quiet

echo "→ $(basename "$MIGRATION")"
run -f "$MIGRATION" 2>&1 | quiet

echo "→ behaviour"
run -f "$T/03_behaviour.sql" 2>&1 | quiet
