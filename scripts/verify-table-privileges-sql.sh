#!/usr/bin/env bash
# Prove the table-privileges revoke on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-table-privileges-sql.sh      (PostgreSQL refuses to run as root: use a normal user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55531}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
createdb -h "$WORK/run" -p "$PORT" -U postgres t
cd "$REPO"
psql -h "$WORK/run" -p "$PORT" -U postgres -d t -v ON_ERROR_STOP=1 -f supabase/tests/table_privileges/01_proof.sql 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 10 ] || { echo "FAIL: fewer than 10 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"
