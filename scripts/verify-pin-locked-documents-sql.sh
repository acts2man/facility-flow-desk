#!/usr/bin/env bash
# Prove the PIN-locked sensitive documents migration against a throwaway
# PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-pin-locked-documents-sql.sh
#
# Order: fixture (live is_exec()/normalize_role(), Supabase API roles and
# default privileges) -> the migration (twice, to prove it re-runs cleanly) ->
# behaviour, which calls everything under SET ROLE anon / authenticated /
# service_role so grant mistakes fail here.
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
T="$REPO/supabase/tests/pin_locked_documents"
MIGRATION="$REPO/supabase/migrations/20261007013041_pin_locked_sensitive_documents.sql"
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
echo "→ $(basename "$MIGRATION") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
echo "→ behaviour"
run -q -f "$T/02_behaviour.sql" 2>&1 | sed -e 's/^psql:.*WARNING:  //'
