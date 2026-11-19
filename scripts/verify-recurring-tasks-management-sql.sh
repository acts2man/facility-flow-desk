#!/usr/bin/env bash
# Prove the Recurring Tasks MANAGEMENT SCREEN migration
# (20261119020205_recurring_tasks_management_screen.sql) against a throwaway
# PostgreSQL cluster. Nothing here touches the live database.
#
#   bash scripts/verify-recurring-tasks-management-sql.sh
#
# Order: fixture (the live table shapes the migrations need, plus auth/cron
# stubs) -> migration 1 (recurring tasks) -> migration 2 (payout templates) ->
# the new migration, applied TWICE to prove it re-runs cleanly -> the local
# checks (supabase/tests/recurring_tasks/05_local_checks.sql).
#
# The dates the local checks pin are the same ones proof 04 pins on live, so a
# wrong date is caught here, before any live contact.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55451}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/recurring_tasks"
M1="$REPO/supabase/migrations/20261117180100_recurring_tasks.sql"
M2="$REPO/supabase/migrations/20261118044356_recurring_tasks_payout_templates.sql"
M3="$REPO/supabase/migrations/20261119020205_recurring_tasks_management_screen.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55451}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
quiet() { PGOPTIONS="-c client_min_messages=warning" run -q "$@" >/dev/null; }

echo "-> fixture"
quiet -f "$T/00_local_fixture.sql"
echo "-> $(basename "$M1")"
quiet -f "$M1"
echo "-> $(basename "$M2")"
quiet -f "$M2"
echo "-> $(basename "$M3") (applied twice)"
quiet -f "$M3"
quiet -f "$M3"
echo "-> local checks"
PGOPTIONS="-c client_min_messages=notice" run -q -f "$T/05_local_checks.sql" 2>&1 \
  | sed -e 's/^psql:[^ ]*NOTICE:  //' -e 's/^NOTICE:  //'
