#!/usr/bin/env bash
# Prove the payout ENGINE reads the shared rate and basis definitions, against a
# throwaway PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-disbursement-rate-sql.sh
#
# generate_disbursement_batch is on the PROTECTED LIST — it is the live payout-run
# engine. That is exactly why this suite exists and why it is thorough: it runs the
# engine for real (p_dry_run = false) on the throwaway cluster and checks every
# write path, not just the arithmetic.
#
# Order:
#   1. the fixture (live table shapes + one worker per defect + controls)
#   2. the engine VERBATIM from production, and its checksum re-computed here —
#      the harness stops if the text is not the text production runs, because the
#      "before" proof is worthless against anything else and the migration's
#      asserted surgery is written against those exact bytes
#   3. the "before" proof: all four defects on that text, plus a DRY-RUN
#      fingerprint of a real payout run
#   4. the migration
#   5. the behaviour proof, which re-runs the same dry run and diffs it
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
T="$REPO/supabase/tests/disbursement_rate"
MIGRATION="$REPO/supabase/migrations/20261001202130_disbursement_batch_shared_rate.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55436}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

# UTF8, like production. The migration asserts that each substitution moved the
# definition length by exactly the substitution arithmetic, and length() counts
# CHARACTERS in UTF8 but BYTES in the SQL_ASCII cluster initdb would default to
# under locale C. The function body contains multibyte characters, so only a UTF8
# cluster exercises the arithmetic production will run.
initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
quiet() { grep -v '^INSERT\|^UPDATE\|^SET\|^CREATE\|^COMMENT\|^GRANT\|^REVOKE\|^NOTIFY\|^DO$\|^$' || true; }

echo "→ fixture"
run -q -f "$T/01_fixture.sql" >/dev/null

echo "→ live engine definition (verbatim from production)"
run -q -f "$T/00_live_generate_disbursement_batch.sql" >/dev/null
check() {
  local got
  got="$(run -qtA -c "select md5(pg_get_functiondef('$1'::regprocedure))")"
  if [ "$got" != "$2" ]; then
    echo "   ✗ $1 differs from the production text (md5 $got, expected $2)" >&2
    exit 1
  fi
  echo "   ✓ $1 matches production ($2)"
}
check 'public.generate_disbursement_batch(date,date,text,boolean,boolean)' e4c4e5ede908840da361a8af8621ce0c

echo "→ before the migration"
run -f "$T/02_before_migration.sql" 2>&1 | quiet

echo "→ $(basename "$MIGRATION")"
run -f "$MIGRATION" 2>&1 | quiet

echo "→ behaviour"
run -f "$T/03_behaviour.sql" 2>&1 | quiet
