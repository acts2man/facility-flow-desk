#!/usr/bin/env bash
# Prove the Edit discharge + Do Not Readmit migration against a throwaway
# PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-discharge-edit-sql.sh
#
# Order: fixture (production table shapes + the production functions this PR
# keeps) → the migration → behaviour (T1–T6 equivalents, refusals) → the
# migration again (re-runnable) → re-run check.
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
T="$REPO/supabase/tests/discharge_edit"
MIGRATION="$REPO/supabase/migrations/20261029132011_discharge_edit_and_do_not_readmit.sql"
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
run -q -f "$T/01_fixture.sql" >/dev/null
echo "→ $(basename "$MIGRATION")"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
echo "→ behaviour"
run -q -f "$T/02_behaviour.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p'
echo "→ $(basename "$MIGRATION") (again)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
run -q -f "$T/03_rerun_check.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p'
