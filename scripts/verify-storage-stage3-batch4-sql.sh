#!/usr/bin/env bash
# Prove storage stage 3 batch 4 on a throwaway PostgreSQL cluster (nothing touches live). PostgreSQL refuses to run as root.
# Reuses the stage 1 fixture (live policies copied in) and access matrix; applies the real stage 1, 2 and batch 1 migration files first.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/storage_stage3_batch4"; F="$REPO/supabase/tests/storage_stage1"
WORK="$(mktemp -d)"; PORT="${PGPORT:-5544}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$F/00_fixture.sql" >/dev/null
cd "$REPO"
MIG="$(ls "$REPO"/supabase/migrations/*_storage_stage3_batch4_private_discharge_paperwork.sql)"
RB="$(ls "$REPO"/supabase/rollbacks/*_rollback_storage_stage3_batch4_private_discharge_paperwork.sql)"
run -d t -v mig="$MIG" -v rb="$RB" -f "$T/01_batch4.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR|INFO' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 14 ] || { echo "FAIL: fewer than 14 PASS lines"; exit 1; }
# the live dry-run statement must parse and end in its own rolled-back exception, leaving the public count where it was
node "$REPO/scripts/storage-stage3-batch4-live-dry-run.mjs" > "$WORK/dry.sql"
run -d t -f "$WORK/dry.sql" 2>&1 | tee "$WORK/dry.txt" || true
grep -q 'DRY RUN (rolled back, nothing persisted)' "$WORK/dry.txt" || { echo "FAIL: dry-run statement did not reach its final RAISE"; exit 1; }
[ "$(run -d t -At -c "select count(*) from storage.buckets where public")" = "6" ] || { echo "FAIL: dry run persisted a change"; exit 1; }
echo "ALL PROOFS PASSED"
