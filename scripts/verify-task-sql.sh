#!/usr/bin/env bash
# Run the Error Found / self-close task migration and its behavioural proof
# against a throwaway PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-task-sql.sh
#
# Requires a local PostgreSQL 15+ (`initdb`, `pg_ctl`, `psql`). The cluster is
# created under a temporary directory and removed on exit.
set -euo pipefail

# Debian/Ubuntu keep the server binaries out of PATH.
for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55433}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture (pre-migration task table, trigger and view)"
run -q -f "$REPO/supabase/tests/task_flow/01_fixture.sql" >/dev/null

for m in 20260908120000_task_error_found_and_self_close \
         20260908120100_operations_routing_token; do
  echo "→ $m"
  run -q -f "$REPO/supabase/migrations/$m.sql" >/dev/null
done

echo "→ behaviour"
run -v seed_path="$REPO/supabase/migrations/20260908120100_operations_routing_token.sql" \
    -f "$REPO/supabase/tests/task_flow/02_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^$'
