#!/usr/bin/env bash
# Local proof (throwaway PostgreSQL 16; nothing touches live). Run as a non-root user.
set -euo pipefail
export PATH="/usr/lib/postgresql/16/bin:$PATH"
REPO="${REPO:-$(cd "$(dirname "$0")/../../.." && pwd)}"; T="$REPO/supabase/tests/email_search_all"
WORK="$(mktemp -d)"; PORT=55541
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null; mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null; sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/00_fixture.sql" >/dev/null
# seed BEFORE the migration so the backfill is exercised
run -d t -q -f "$T/01_seed.sql" >/dev/null
run -d t -q -f "$REPO/supabase/migrations/20270104110000_email_search_message_text.sql" >/dev/null
run -d t -q -f "$REPO/supabase/migrations/20270104133000_email_search_thread_first.sql" >/dev/null
run -d t -f "$T/02_checks.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR|ms' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
echo "ALL PROOFS PASSED"
