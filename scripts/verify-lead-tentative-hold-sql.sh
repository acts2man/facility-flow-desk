#!/usr/bin/env bash
# Prove the lead tentative-hold CHECKs, validate + audit triggers against a throwaway PostgreSQL cluster.
# Nothing here touches the live database.
#
#   ./scripts/verify-lead-tentative-hold-sql.sh
#
# Order: fixture (table shapes + rows) → the migration (twice, to prove
# it re-runs cleanly) → behaviour.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55442}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/lead_tentative_hold"
MIGRATION="$REPO/supabase/migrations/20261012133304_lead_tentative_hold.sql"
MIGRATION2="$REPO/supabase/migrations/20261013202556_lead_tentative_status.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55442}"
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
echo "→ $(basename "$MIGRATION2") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION2" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION2" >/dev/null
echo "→ status behaviour"
run -q -f "$T/03_status.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p'
