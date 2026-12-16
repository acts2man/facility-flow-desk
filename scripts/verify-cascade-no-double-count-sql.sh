#!/usr/bin/env bash
# Run migration 20261216104500 (overpayments counted once) and its behaviour
# proof against a throwaway PostgreSQL cluster. Nothing here touches live.
#
#   ./scripts/verify-cascade-no-double-count-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55437}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
cd "$REPO"
T=supabase/tests/cascade_no_double_count
echo "→ fixture";   run -q -f "$T/01_local_fixture.sql" >/dev/null
echo "→ migration"; PGOPTIONS='-c check_function_bodies=off' run -q -f supabase/migrations/20261216104500_cascade_no_double_count.sql >/dev/null
echo "→ behaviour"; run -q -f "$T/02_checks.sql"
