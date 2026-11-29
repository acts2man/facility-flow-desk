#!/usr/bin/env bash
# Prove storage stage 1 on a throwaway PostgreSQL cluster (nothing touches live). PostgreSQL refuses to run as root.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/storage_stage1"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55541}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/00_fixture.sql" >/dev/null
cd "$REPO"
MIG="$(ls "$REPO"/supabase/migrations/*_storage_stage1_private_empty_buckets.sql)"
run -d t -v mig="$MIG" -f "$T/01_stage1.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR|INFO' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 14 ] || { echo "FAIL: fewer than 14 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"
