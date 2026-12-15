#!/usr/bin/env bash
# Prove the overseer rules migration on a THROWAWAY PostgreSQL cluster. Nothing touches the live database.
#   bash supabase/tests/overseer_rules/run_local_proof.sh      (PostgreSQL refuses to run as root: run as a normal user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../.." && pwd)}"
T="$REPO/supabase/tests/overseer_rules"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55561}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/00_fixture.sql" >/dev/null
MIG="$(ls "$REPO"/supabase/migrations/*_overseer_rules.sql)"
RB="$(ls "$REPO"/supabase/rollbacks/*_rollback_overseer_rules.sql)"
run -d t -v mig="$MIG" -v rb="$RB" -f "$T/01_rules_proof.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | sed 's/^psql:[^ ]* NOTICE:  *//' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
echo "PASS count: $(grep -c PASS "$WORK/out.txt")"
echo "ALL PROOFS PASSED"
