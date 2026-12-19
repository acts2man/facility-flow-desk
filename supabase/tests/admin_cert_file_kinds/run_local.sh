#!/usr/bin/env bash
# PRE-FLIGHT on a throwaway PostgreSQL cluster. Nothing touches live. It runs the SAME assembled batch that is then run, rolled
# back, on live, against a small model: the admin_certificates fixture, the committed admin_certificates_tables and
# admin_certificate_files migrations, the storage model from admin_cert_files, and 00_fixture_exec.sql (is_exec_projects_access()
# with the live body, plus two rows shaped like the two on live). Then it applies the migration and the rollback file for real.
#   bash supabase/tests/admin_cert_file_kinds/run_local.sh     (as root it re-runs itself as `nobody`: PostgreSQL refuses root)
set -euo pipefail
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../.." && pwd)}"
if [ "$(id -u)" = 0 ]; then
  chmod -R a+rX "$REPO/supabase" 2>/dev/null || true
  exec runuser -u nobody -- env REPO="$REPO" HOME=/tmp ADMIN_CERT_KINDS_MIG="${ADMIN_CERT_KINDS_MIG:-}" ONLY_BATCH="${ONLY_BATCH:-}" PGPORT="${PGPORT:-55571}" bash "$REPO/supabase/tests/admin_cert_file_kinds/run_local.sh"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
T="$REPO/supabase/tests/admin_cert_file_kinds"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55571}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -X -h "$WORK/run" -p "$PORT" -U postgres "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -v ON_ERROR_STOP=1 -f "$REPO/supabase/tests/admin_certificates/00_fixture.sql" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$REPO"/supabase/migrations/*_admin_certificates_tables.sql >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$REPO/supabase/tests/admin_cert_files/00_fixture_storage.sql" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$REPO"/supabase/migrations/*_admin_certificate_files.sql >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$T/00_fixture_exec.sql" >/dev/null
MIG="${ADMIN_CERT_KINDS_MIG:-$(ls "$REPO"/supabase/migrations/*_admin_cert_file_kinds_and_remove.sql)}"
RB="$(ls "$REPO"/supabase/rollbacks/*_rollback_admin_cert_file_kinds_and_remove.sql)"
python3 -I "$T/assemble.py" > "$WORK/batch.sql"
SHAPE="select md5(string_agg(x, '|' order by x)) from (
  select 'col:' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') x from information_schema.columns where table_schema = 'public' and table_name = 'admin_cert_file'
  union all select 'con:' || conname || ':' || pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.admin_cert_file'::regclass
  union all select 'idx:' || indexdef from pg_indexes where schemaname = 'public' and tablename = 'admin_cert_file'
  union all select 'pol:' || policyname || ':' || cmd || ':' || coalesce(qual, '') || ':' || coalesce(with_check, '') from pg_policies where schemaname = 'public' and tablename = 'admin_cert_file'
  union all select 'fn:' || p.oid::regprocedure::text || ':' || md5(p.prosrc) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'admin\_cert\_file\_%'
  union all select 'row:' || concat_ws(':', id, storage_path, is_current, replaced_at) from public.admin_cert_file) s"
BEFORE="$(run -d t -Atc "$SHAPE")"
echo "== 1. the rolled-back batch =="
run -d t -f "$WORK/batch.sql" > "$WORK/out.txt" 2>&1 || true
sed -E 's/^psql:[^ ]+ ERROR:  //' "$WORK/out.txt" | grep -v -E '^(BEGIN|ROLLBACK|CONTEXT:|PL/pgSQL function)' | tee "$WORK/report.txt"
grep -q 'DRY RUN (rolled back, nothing persisted)' "$WORK/report.txt" || { echo "FAIL: the batch did not reach its read-out"; exit 1; }
if [ -n "${ONLY_BATCH:-}" ]; then exit 0; fi
grep -q '^identical=true' "$WORK/report.txt" || { echo "FAIL: executed text differs from the committed file"; exit 1; }
grep -qE '^checks: [0-9]+ PASS, 0 FAIL' "$WORK/report.txt" || { echo "FAIL: at least one check failed"; exit 1; }
echo "== 2. nothing persisted =="
[ "$(run -d t -Atc "$SHAPE")" = "$BEFORE" ] || { echo "FAIL: admin_cert_file shape / rows / functions differ after the batch"; exit 1; }
echo "PASS  after the batch: admin_cert_file columns, constraints, indexes, policies, functions and rows are as before"
echo "== 3. apply for real (throwaway only), a second apply stops, the rollback file, re-apply =="
run -d t -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null 2>&1 && { echo "FAIL: a second apply should stop"; exit 1; } || echo "PASS  a second apply stops (the kind column already exists)"
run -d t -q -c "insert into public.admin_cert_file(certificate_id, storage_path, file_name, mime_type, size_bytes, kind) select certificate_id, certificate_id::text || '/1700000009999-x.pdf', 'x.pdf', 'application/pdf', 1, 'approval_email' from public.admin_cert_file limit 1" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$RB" >/dev/null 2>&1 && { echo "FAIL: the rollback should refuse while another kind exists"; exit 1; } || echo "PASS  the rollback file refuses while a non-certificate document exists"
run -d t -q -c "set storage.allow_delete_query = 'true'; delete from public.admin_cert_file where kind <> 'certificate'" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$RB" >/dev/null
[ "$(run -d t -Atc "$SHAPE")" = "$BEFORE" ] || { echo "FAIL: after the rollback file the table is not exactly as before"; exit 1; }
echo "PASS  after the rollback file: admin_cert_file shape, policies, functions and rows are byte-for-byte what they were before"
run -d t -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null && echo "PASS  the migration applies again after the rollback"
echo "LOCAL PRE-FLIGHT PASSED"
