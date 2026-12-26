#!/usr/bin/env bash
# Prove the duplicate person check (shared search, BEFORE INSERT guard on lead
# and resident, override stamping + Administrative note, import hatch) against
# a throwaway PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-duplicate-person-check-sql.sh
#
# Order: fixture (table shapes + rows) → the migration (twice, to prove it
# re-runs cleanly) → behaviour; then the convert_to_resident fix the same way.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55443}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/duplicate_person_check"
MIGRATION="$REPO/supabase/migrations/20261029132630_duplicate_person_check.sql"
MIGRATION2="$REPO/supabase/migrations/20261030180617_convert_to_resident_source_lead.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55443}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture"
run -q -f "$T/01_fixture.sql" >/dev/null
echo "→ $(basename "$MIGRATION") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
echo "→ behaviour"
run -q -f "$T/02_behaviour.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p'
echo "→ convert_to_resident fixture (live text before the fix)"
run -q -f "$T/03_convert_fixture.sql" >/dev/null
run -q -f "$T/04_convert_before.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p'
echo "→ $(basename "$MIGRATION2") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION2" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION2" >/dev/null
echo "→ convert_to_resident behaviour"
run -q -f "$T/05_convert_after.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p'
