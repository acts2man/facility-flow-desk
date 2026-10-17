#!/usr/bin/env bash
# Prove the transportation rides Phase 1 schema, pricing, LLC and write-in vendor trigger against a throwaway PostgreSQL cluster.
# Nothing here touches the live database.
#
#   ./scripts/verify-transportation-rides-sql.sh
#
# Order: fixture (table shapes + rows) → the migration (twice, to prove
# it re-runs cleanly) → behaviour.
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
T="$REPO/supabase/tests/transportation_rides"
MIGRATION="$REPO/supabase/migrations/20261013171758_transportation_rides_phase1.sql"
DENTIST="$REPO/supabase/migrations/20261013193728_resident_dentist_and_pcp_address.sql"
PHASE3="$REPO/supabase/migrations/20261013194221_transportation_rides_phase3_pni_sync.sql"
PRICELOCK="$REPO/supabase/migrations/20261017040720_transport_paid_ride_price_lock.sql"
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
echo "→ $(basename "$DENTIST") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$DENTIST" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$DENTIST" >/dev/null
echo "→ $(basename "$PHASE3") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PHASE3" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PHASE3" >/dev/null
echo "→ $(basename "$PRICELOCK") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PRICELOCK" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PRICELOCK" >/dev/null
echo "→ behaviour"
run -q -f "$T/02_behaviour.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p; /ERROR/p'
run -q -f "$T/03_phase3_pni_sync.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p; /ERROR/p'
run -q -f "$T/03b_paid_ride_price_lock.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p; /ERROR/p'
