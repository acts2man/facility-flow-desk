#!/usr/bin/env bash
# Prove 20261118031500_placement_payouts_phase_a.sql against a throwaway
# PostgreSQL cluster: the rules, the triggers (both orders of a conversion, and
# a forced failure that must only warn), the fee stamp, the queues, the access
# gates, and that no payment table is written. Nothing here touches live.
#
#   ./scripts/verify-placement-payouts-sql.sh          # prints the full report
#
# Order: fixture -> the migration (twice, to prove it re-runs cleanly) -> the
# rolled-back proof, whose report arrives as the error text.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55447}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/placement_payouts"
MIGRATION="${MIGRATION_FILE:-$REPO/supabase/migrations/20261118031500_placement_payouts_phase_a.sql}"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55447}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres "$@"; }

echo "→ fixture"
run -q -v ON_ERROR_STOP=1 -f "$T/00_local_fixture.sql" >/dev/null

echo "→ migration, applied twice (must re-run cleanly)"
run -q -v ON_ERROR_STOP=1 -f "$MIGRATION" >/dev/null
run -q -v ON_ERROR_STOP=1 -f "$MIGRATION" >/dev/null

echo "→ rolled-back proof"
# The proof ends in RAISE EXCEPTION on purpose; its text is the report.
OUT="$(run -q -f "${TEST_FILE:-$T/01_rollback_test.sql}" 2>&1 || true)"
echo "$OUT" | sed -e 's/^psql:[^ ]* ERROR:  //' -e 's/^ERROR:  //'
if echo "$OUT" | grep -qE "^FAIL |FATAL:"; then echo "placement payouts: FAILED"; exit 1; fi
if ! echo "$OUT" | grep -q "RESULT: [0-9]* PASS, 0 FAIL"; then echo "placement payouts: no result line"; exit 1; fi
echo "placement payouts: all checks passed"
