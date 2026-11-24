#!/usr/bin/env bash
# Prove the Security Policies migration on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-security-policies-sql.sh      (PostgreSQL refuses to run as root: use a normal user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/security_policies"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55531}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/00_fixture.sql" >/dev/null
# The migration and the proof go in ONE session, like the live run (the proof ends by raising, which rolls everything back).
cat "$REPO"/supabase/migrations/*_security_policies.sql "$T/01_rollback_test.sql" > "$WORK/all.sql"
run -d t -f "$WORK/all.sql" > "$WORK/out.txt" 2>&1 || true
cat "$WORK/out.txt" | sed -n '/=====/,/end of report/p'
grep -q "0 FAIL" "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c ' PASS ' "$WORK/out.txt")" -ge 60 ] || { echo "FAIL: fewer than 60 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"
