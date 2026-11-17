#!/usr/bin/env bash
# Prove the AI Developer ticket-thread migration on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-ai-developer-threads-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
W="$REPO/supabase/tests/ai_developer_worker"; T="$REPO/supabase/tests/ai_developer_threads"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55438}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$W/01_fixture.sql" >/dev/null
run -d t -q -f "$T/01_fixture.sql" >/dev/null
for m in "$REPO"/supabase/migrations/*_ai_developer_queue.sql "$REPO"/supabase/migrations/*_ai_developer_worker_queue.sql "$REPO"/supabase/migrations/*_ai_developer_worker_integration.sql "$REPO"/supabase/migrations/*_ai_developer_ticket_threads.sql; do
  run -d t -q -f "$m" >/dev/null
done
run -d t -f "$T/02_behaviour.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 30 ] || { echo "FAIL: fewer than 30 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"
