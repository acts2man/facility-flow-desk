#!/usr/bin/env bash
# Prove 20261207034443_overseer_accountability_report.sql on a throwaway PostgreSQL cluster built from the live SHAPE
# (supabase/tests/overseer_accountability/00_local_fixture.sql). Nothing here touches live.
#
#   ./scripts/verify-overseer-accountability-sql.sh              # prints the full report
#   MIGRATION_FILE=/path/to/broken.sql ./scripts/...             # used by the mutation script
#
# Order: fixture -> migration (twice, must re-run cleanly) -> rolled-back proof (its error text is the report).
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55461}" \
       MIGRATION_FILE="${MIGRATION_FILE:-}" TEST_FILE="${TEST_FILE:-}" QUIET="${QUIET:-}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/overseer_accountability"
MIGRATION="${MIGRATION_FILE:-$REPO/supabase/migrations/20261207034443_overseer_accountability_report.sql}"
TESTF="${TEST_FILE:-$T/01_rollback_test.sql}"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55461}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres "$@"; }

say() { [ -n "${QUIET:-}" ] || echo "$@"; }
say "→ fixture"
run -q -v ON_ERROR_STOP=1 -f "$T/00_local_fixture.sql" >/dev/null
say "→ migration, applied twice (must re-run cleanly)"
run -q -v ON_ERROR_STOP=1 -f "$MIGRATION" >/dev/null
run -q -v ON_ERROR_STOP=1 -f "$MIGRATION" >/dev/null

say "→ rolled-back proof"
OUT="$(run -q -f "$TESTF" 2>&1 || true)"
if [ -n "${QUIET:-}" ]; then
  echo "$OUT" | grep -E "^RESULT:|^FAIL |^psql:.*ERROR|FATAL" | sed -e 's/^psql:[^ ]* ERROR:  //' -e 's/^ERROR:  //' || true
else
  echo "$OUT" | sed -e 's/^psql:[^ ]* ERROR:  //' -e 's/^ERROR:  //'
fi
if echo "$OUT" | grep -qE "^FAIL |FATAL:"; then echo "overseer accountability: FAILED"; exit 1; fi
if ! echo "$OUT" | grep -q "RESULT: [0-9]* PASS, 0 FAIL"; then echo "overseer accountability: no clean result line"; exit 1; fi
say "overseer accountability: all checks passed"
