#!/usr/bin/env bash
# Prove the time-off cron_token change on a throwaway PostgreSQL cluster (nothing touches live). PostgreSQL refuses to run as root.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/time_off_cron_token"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55543}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/00_fixture.sql" >/dev/null
cd "$REPO"
MIG="$(ls "$REPO"/supabase/migrations/*_time_off_callers_send_cron_token.sql)"
RB="$(ls "$REPO"/supabase/rollbacks/*_rollback_time_off_callers_send_cron_token.sql)"
run -d t -v mig="$MIG" -v rb="$RB" -f "$T/01_proof.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR|INFO' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 15 ] || { echo "FAIL: fewer than 15 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"
