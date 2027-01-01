#!/usr/bin/env bash
# Local proof (throwaway PostgreSQL 16; nothing touches live). Run as a non-root user.
set -euo pipefail
export PATH="/usr/lib/postgresql/16/bin:$PATH"
REPO="${REPO:-$(cd "$(dirname "$0")/../../.." && pwd)}"; T="$REPO/supabase/tests/email_shared_folders"
WORK="$(mktemp -d)"; PORT=55543
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null; mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null; sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -v ON_ERROR_STOP=1 -f "$T/00_fixture.sql" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$T/01_seed.sql" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$REPO/supabase/migrations/20270104124500_shared_inbox_folders_and_rules.sql" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$REPO/supabase/migrations/20270104141500_shared_folders_llc_inboxes.sql" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$REPO/supabase/migrations/20270104151500_shared_folder_adopt_personal.sql" >/dev/null
run -d t -f "$T/02_checks.sql" 2>&1 | grep -E "PASS|FAIL|ERROR" | tee "$WORK/out.txt"
run -d t -f "$REPO/supabase/tests/email_shared_folders_llc/01_checks.sql" 2>&1 | grep -E "PASS|FAIL|ERROR" | tee -a "$WORK/out.txt"
run -d t -f "$REPO/supabase/tests/email_shared_folders_llc/02_adopt_checks.sql" 2>&1 | grep -E "PASS|FAIL|ERROR" | tee -a "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
echo "ALL PROOFS PASSED"
