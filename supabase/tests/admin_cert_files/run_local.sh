#!/usr/bin/env bash
# PRE-FLIGHT on a throwaway PostgreSQL cluster. Nothing touches live. It runs the SAME assembled batch that is then run,
# rolled back, on live, against a small model of the live objects (the Part 1 fixture, the committed Part 1 migration, and
# 00_fixture_storage.sql). It also applies the migration and then the rollback file for real on the throwaway cluster.
#   bash supabase/tests/admin_cert_files/run_local.sh        (as root it re-runs itself as `nobody`: PostgreSQL refuses root)
# Not wired into CI. The live rolled-back run (PROOF_RESULT.txt) is the proof; this only catches a broken batch early.
set -euo pipefail
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../.." && pwd)}"
if [ "$(id -u)" = 0 ]; then
  chmod -R a+rX "$REPO/supabase" 2>/dev/null || true
  exec runuser -u nobody -- env REPO="$REPO" HOME=/tmp ADMIN_CERT_FILES_MIG="${ADMIN_CERT_FILES_MIG:-}" ONLY_BATCH="${ONLY_BATCH:-}" bash "$REPO/supabase/tests/admin_cert_files/run_local.sh"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
T="$REPO/supabase/tests/admin_cert_files"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55561}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -X -h "$WORK/run" -p "$PORT" -U postgres "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -v ON_ERROR_STOP=1 -f "$REPO/supabase/tests/admin_certificates/00_fixture.sql" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$REPO"/supabase/migrations/*_admin_certificates_tables.sql >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$T/00_fixture_storage.sql" >/dev/null
MIG="${ADMIN_CERT_FILES_MIG:-$(ls "$REPO"/supabase/migrations/*_admin_certificate_files.sql)}"
RB="$(ls "$REPO"/supabase/rollbacks/*_rollback_admin_certificate_files.sql)"
python3 -I "$T/assemble.py" > "$WORK/batch.sql"
echo "== 1. the rolled-back batch =="
run -d t -f "$WORK/batch.sql" > "$WORK/out.txt" 2>&1 || true
sed -E 's/^psql:[^ ]+ ERROR:  //' "$WORK/out.txt" | grep -v -E '^(BEGIN|ROLLBACK|CONTEXT:|PL/pgSQL function)' | tee "$WORK/report.txt"
grep -q 'DRY RUN (rolled back, nothing persisted)' "$WORK/report.txt" || { echo "FAIL: the batch did not reach its read-out"; exit 1; }
if [ -n "${ONLY_BATCH:-}" ]; then grep -E '^(checks:|FAIL  )' "$WORK/report.txt" > "$WORK/mut.txt" || true; cat "$WORK/mut.txt" > /dev/null; exit 0; fi
grep -q '^identical=true' "$WORK/report.txt" || { echo "FAIL: executed text differs from the committed file"; exit 1; }
grep -qE '^checks: [0-9]+ PASS, 0 FAIL' "$WORK/report.txt" || { echo "FAIL: at least one check failed"; exit 1; }
[ -z "${ONLY_BATCH:-}" ] || exit 0
echo "== 2. nothing persisted =="
[ "$(run -d t -Atc "select (to_regclass('public.admin_cert_file') is null)::text || ' ' || (select count(*) from storage.buckets where id = 'admin-certificate-files') || ' ' || (select count(*) from pg_policies where schemaname = 'storage' and policyname like 'admin_certificate_files%')")" = "true 0 0" ] || { echo "FAIL: something persisted"; exit 1; }
echo "PASS  after the batch: no table, no bucket row, no policy"
echo "== 3. apply for real (throwaway cluster only), then the rollback file =="
run -d t -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null 2>&1 && { echo "FAIL: a second apply should stop on the existing table"; exit 1; } || echo "PASS  a second apply stops (the table already exists); it is not silently re-run"
run -d t -q -v ON_ERROR_STOP=1 -f "$RB" >/dev/null
[ "$(run -d t -Atc "select (to_regclass('public.admin_cert_file') is null)::text || ' ' || (select count(*) from pg_policies where schemaname = 'storage' and policyname like 'admin_certificate_files%') || ' ' || (select count(*) from pg_proc where proname like 'admin_cert_file%') || ' ' || (select count(*) from storage.buckets where id = 'admin-certificate-files') || ' ' || (to_regprocedure('public.is_admin_cert_access()') is not null)::text || ' ' || (select count(*) from information_schema.columns where table_name = 'admin_certificate' and column_name = 'certificate_file_url')")" = "true 0 0 1 true 1" ] || { echo "FAIL: rollback left the wrong state"; exit 1; }
echo "PASS  after the rollback file: table, both policies and both functions gone; the (now unreachable, private) bucket row, the gate and certificate_file_url remain"
run -d t -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null && echo "PASS  the migration applies again after the rollback (the bucket insert is idempotent)"
echo "LOCAL PRE-FLIGHT PASSED"
