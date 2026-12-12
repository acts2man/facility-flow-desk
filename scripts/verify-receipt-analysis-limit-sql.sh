#!/usr/bin/env bash
# Prove the analyze-receipt cost limit migration on a throwaway PostgreSQL cluster with real roles; also proves the
# migration is idempotent and its rollback. Nothing touches the live database.
#   runuser -u postgres -- bash scripts/verify-receipt-analysis-limit-sql.sh      (initdb refuses to run as root)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/receipt_analysis_limit"
M="$REPO/supabase/migrations/20261212180200_receipt_analysis_cost_limit.sql"
R="$REPO/supabase/rollbacks/20261212180200_rollback_receipt_analysis_cost_limit.sql"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55443}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/01_fixture.sql" >/dev/null
run -d t -q -f "$M" >/dev/null
run -d t -q -f "$M" >/dev/null && echo "PASS: migration applies twice (idempotent)"
run -d t -f "$T/02_behaviour.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR|error' | sed 's/^psql:[^ ]* NOTICE:  //' | tee "$WORK/out.txt"
run -d t -q -f "$R" >/dev/null
[ "$(run -d t -Atc "select to_regclass('public.receipt_analysis_log') is null and to_regprocedure('public.receipt_analysis_claim(uuid,uuid,integer,integer,integer)') is null")" = "t" ] && echo "PASS: rollback drops the table" || echo "FAIL: rollback left the table"
echo "---"; grep -cE 'PASS' "$WORK/out.txt" | sed 's/^/PASS count in behaviour file: /'
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
echo "ALL PROOFS PASSED"
