#!/usr/bin/env bash
# Prove staff_directory field visibility (and its rollback) on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-staff-directory-field-visibility-sql.sh     (PostgreSQL refuses to run as root: use a normal user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/staff_directory_field_visibility"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55551}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
cd "$REPO"
# The proof reads the migrations and the rollback itself (\i), so what is tested is the committed files.
PRIOR="$(ls "$REPO"/supabase/migrations/*_rls_people_staff_pay.sql)"
MIG="$(ls "$REPO"/supabase/migrations/*_staff_directory_field_visibility.sql)"
RB="$(ls "$REPO"/supabase/rollbacks/*_rollback_staff_directory_field_visibility.sql)"
run -d t -q -v prior="$PRIOR" -f "$T/00_fixture.sql" >/dev/null
run -d t -v mig="$MIG" -v rb="$RB" -f "$T/01_visibility.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR|INFO' | sed 's/^psql:[^ ]* //' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 200 ] || { echo "FAIL: fewer than 200 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"
