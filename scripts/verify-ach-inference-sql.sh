#!/usr/bin/env bash
# Run the ACH-inference migration and its behavioural proof against a throwaway
# PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-ach-inference-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55433}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
cd "$REPO"
echo "→ fixture";   run -q -f supabase/tests/ach_inference/01_fixture.sql >/dev/null
echo "→ migration"; run -q -f supabase/migrations/20260907120000_ach_enrollment_inferred_from_payment.sql >/dev/null
echo "→ behaviour"; run -f supabase/tests/ach_inference/02_behaviour.sql 2>&1 | grep -v '^INSERT\|^UPDATE\|^SET\|^BEGIN\|^ROLLBACK\|^$'
