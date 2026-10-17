#!/usr/bin/env bash
# Prove that resident.placement_type follows the destination home on a move,
# against a throwaway PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-placement-type-sync-sql.sh
#
# Order: fixture (live table shapes + the LIVE transfer_resident and
# sync_resident_from_assignment) → "before" proof (the live code keeps
# bed_lease; rolled back) → the migration → behaviour (the three cases through
# the real transfer_resident) → the migration again → re-run check.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55446}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/placement_type_sync"
MIGRATION="$REPO/supabase/migrations/20261017040744_placement_type_follows_destination_home.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55446}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture"
run -q -f "$T/01_fixture.sql" >/dev/null
echo "→ before the migration (live code)"
run -q -f "$T/00_before.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p'
echo "→ $(basename "$MIGRATION")"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
echo "→ behaviour"
run -q -f "$T/02_behaviour.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p'
echo "→ $(basename "$MIGRATION") (again)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
run -q -f "$T/03_rerun_check.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p'
