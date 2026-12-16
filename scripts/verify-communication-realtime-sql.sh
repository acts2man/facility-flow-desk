#!/usr/bin/env bash
# Prove 20261129071710_communication_message_realtime.sql against a throwaway
# PostgreSQL cluster. Nothing here touches the live database.
#
#   bash scripts/verify-communication-realtime-sql.sh
#
# Order: fixture (live preconditions) → the migration, applied TWICE (a second
# `alter publication ... add table` without the guard raises 42710, so simply
# getting past this step proves the guard) → assertions about what did and did
# not change.
#
# NOTE: this script is NOT wired into .github/workflows/verify-migrations.yml —
# that file is a protected path. Run it by hand.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55473}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/communication_realtime"
MIGRATION="$REPO/supabase/migrations/20261129071710_communication_message_realtime.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55473}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture (live preconditions: publication holds only ticket_message)"
run -q -f "$T/01_fixture.sql" >/dev/null
echo "→ $(basename "$MIGRATION") (applied twice — proves the re-run guard)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
echo "→ behaviour"
run -q -f "$T/02_behaviour.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; s/^NOTICE:  //p'
