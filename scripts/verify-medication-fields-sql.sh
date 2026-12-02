#!/usr/bin/env bash
# Prove the medication pharmacy-fields migration (and its rollback) on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-medication-fields-sql.sh     (PostgreSQL refuses to run as root: use a normal user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/medication_fields"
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
# The proofs read the migration and the rollback themselves (\i), so what is tested is the committed files.
MIG="$(ls "$REPO"/supabase/migrations/*_medication_pharmacy_fields.sql)"
RB="$(ls "$REPO"/supabase/rollbacks/*_rollback_medication_pharmacy_fields.sql)"
run -d t -v mig="$MIG" -v rb="$RB" -f "$T/01_migration_test.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee "$WORK/out1.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out1.txt" || { echo "FAIL found in migration proof"; exit 1; }
[ "$(grep -c PASS "$WORK/out1.txt")" -ge 50 ] || { echo "FAIL: fewer than 50 PASS lines in the migration proof"; exit 1; }
run -d t -v mig="$MIG" -v rb="$RB" -f "$T/02_rollback_test.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee "$WORK/out2.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out2.txt" || { echo "FAIL found in rollback proof"; exit 1; }
[ "$(grep -c PASS "$WORK/out2.txt")" -ge 13 ] || { echo "FAIL: fewer than 13 PASS lines in the rollback proof"; exit 1; }
echo "migration proof: $(grep -c PASS "$WORK/out1.txt") PASS; rollback proof: $(grep -c PASS "$WORK/out2.txt") PASS"
echo "ALL PROOFS PASSED"
