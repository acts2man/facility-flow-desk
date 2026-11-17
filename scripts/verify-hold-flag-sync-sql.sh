#!/usr/bin/env bash
# Prove the hold -> billing-flag sync migration against a throwaway PostgreSQL
# cluster. Nothing here touches the live database.
#
#   ./scripts/verify-hold-flag-sync-sql.sh
#
# Order: fixture (table shapes + the live pre-migration functions) -> tests
# (control for the two old bugs, then the migration is loaded INSIDE the test
# transaction, then (a)-(g); ends in ROLLBACK).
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
T="$REPO/supabase/tests/hold_flag_sync"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55447}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture"
run -q -f "$T/0_fixture.sql" >/dev/null
echo "→ tests"
cd "$T"
run -q -f "$T/2_hold_flag_tests.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; s/^psql:.*WARNING:  /WARNING: /p; /ERROR/p'
