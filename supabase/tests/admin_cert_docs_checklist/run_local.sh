#!/usr/bin/env bash
# PRE-FLIGHT on a throwaway PostgreSQL cluster. Nothing touches live. It runs the SAME assembled batch that is then run,
# rolled back, on live, against a small model of the live objects (Part 1 fixture + migration, the files fixture + migration,
# 00_fixture_pre.sql). It also applies the migration and the rollback file for real on the throwaway cluster.
#   bash supabase/tests/admin_cert_docs_checklist/run_local.sh   (as root it re-runs itself as `nobody`: PostgreSQL refuses root)
set -euo pipefail
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../.." && pwd)}"
if [ "$(id -u)" = 0 ]; then
  chmod -R a+rX "$REPO/supabase" "$REPO/src/lib/adminCertificates.js" 2>/dev/null || true
  exec runuser -u nobody -- env REPO="$REPO" HOME=/tmp ADMIN_CERT_DOCS_MIG="${ADMIN_CERT_DOCS_MIG:-}" ONLY_BATCH="${ONLY_BATCH:-}" ASSEMBLE_ARGS="${ASSEMBLE_ARGS:-}" bash "$REPO/supabase/tests/admin_cert_docs_checklist/run_local.sh"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
T="$REPO/supabase/tests/admin_cert_docs_checklist"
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
run -d t -q -v ON_ERROR_STOP=1 -f "$T/00_fixture_pre.sql" >/dev/null
MIG="${ADMIN_CERT_DOCS_MIG:-$(ls "$REPO"/supabase/migrations/*_admin_cert_docs_and_checklist.sql)}"
RB="$(ls "$REPO"/supabase/rollbacks/*_rollback_admin_cert_docs_and_checklist.sql)"
python3 -I "$T/assemble.py" ${ASSEMBLE_ARGS:-} > "$WORK/batch.sql"
echo "== 1. the rolled-back batch =="
run -d t -f "$WORK/batch.sql" > "$WORK/out.txt" 2>&1 || true
sed -E 's/^psql:[^ ]+ ERROR:  //' "$WORK/out.txt" | grep -v -E '^(BEGIN|ROLLBACK|CONTEXT:|PL/pgSQL function)' | tee "$WORK/report.txt"
grep -q 'DRY RUN (rolled back, nothing persisted)' "$WORK/report.txt" || { echo "FAIL: the batch did not reach its read-out"; exit 1; }
if [ -n "${ONLY_BATCH:-}" ]; then exit 0; fi
grep -q '^identical=true' "$WORK/report.txt" || { echo "FAIL: executed text differs from the committed file"; exit 1; }
grep -qE '^checks: [0-9]+ PASS, 0 FAIL' "$WORK/report.txt" || { echo "FAIL: at least one check failed"; exit 1; }
echo "== 2. nothing persisted =="
fp() { run -d t -Atc "select md5(coalesce((select string_agg(policyname||cmd||coalesce(qual,'')||coalesce(with_check,''), '|' order by policyname) from pg_policies where tablename='admin_cert_file'),'') || (select string_agg(proname||md5(prosrc), '|' order by proname) from pg_proc where proname like 'admin_cert_file%') || (select string_agg(indexdef, '|' order by indexname) from pg_indexes where tablename='admin_cert_file') || (select string_agg(column_name, '|' order by ordinal_position) from information_schema.columns where table_name='admin_cert_file') || (select string_agg(constraint_name, '|' order by constraint_name) from information_schema.table_constraints where table_name='admin_cert_file') || (select count(*) from information_schema.column_privileges where table_name='admin_cert_file' and grantee='authenticated' and privilege_type='UPDATE') || (select md5(string_agg(t::text, '|' order by t::text)) from public.admin_cert_packet_item t))"; }
BEFORE="$(fp)"
[ "$(run -d t -Atc "select (to_regclass('public.admin_cert_packet_template') is null)::text || ' ' || (select count(*) from information_schema.columns where table_name='admin_cert_file' and column_name='kind')")" = "true 0" ] || { echo "FAIL: something persisted"; exit 1; }
echo "PASS  after the batch: no template table, no kind column"
echo "== 3. apply for real (throwaway cluster only), then the rollback file =="
run -d t -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null
[ "$(run -d t -Atc "select count(*) from admin_cert_packet_template")" = "12" ] || { echo "FAIL: seed count"; exit 1; }
run -d t -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null 2>&1 && { echo "FAIL: a second apply should stop on the existing column"; exit 1; } || echo "PASS  a second apply stops (the column already exists); it is not silently re-run"
# the rollback must STOP while a non-certificate or removed row exists
run -d t -q -c "insert into admin_cert_file(certificate_id, storage_path, file_name, mime_type, size_bytes, kind) values ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000b1/1700000000102-x.pdf','x.pdf','application/pdf',1,'other')" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$RB" >/dev/null 2>&1 && { echo "FAIL: the rollback should stop while a non-certificate document exists"; exit 1; } || echo "PASS  the rollback refuses while a document of another kind exists (nothing changed)"
[ "$(run -d t -Atc "select (to_regclass('public.admin_cert_packet_template') is not null)::text")" = "true" ] || { echo "FAIL: the stopped rollback changed something"; exit 1; }
run -d t -q -c "update admin_cert_file set removed_at = now(), removed_by = gen_random_uuid(), removed_reason = 'zz removed for test' where file_name = 'x.pdf'; update admin_cert_file set kind = 'certificate', is_current = false, replaced_at = now() where file_name = 'x.pdf'" >/dev/null 2>&1 || true
run -d t -q -c "alter table admin_cert_file disable trigger user" >/dev/null
run -d t -q -c "update admin_cert_file set kind='certificate', is_current=false, replaced_at=now(), removed_at=now(), removed_by=gen_random_uuid(), removed_reason='zz removed for test' where file_name='x.pdf'" >/dev/null
run -d t -q -c "alter table admin_cert_file enable trigger user" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$RB" >/dev/null 2>&1 && { echo "FAIL: the rollback should stop while a removed document exists"; exit 1; } || echo "PASS  the rollback refuses while a removed document exists (nothing changed)"
run -d t -q -c "alter table admin_cert_file disable trigger user" >/dev/null
run -d t -q -c "update admin_cert_file set removed_at=null, removed_by=null, removed_reason=null where file_name='x.pdf'" >/dev/null
run -d t -q -c "alter table admin_cert_file enable trigger user" >/dev/null
run -d t -q -v ON_ERROR_STOP=1 -f "$RB" >/dev/null
[ "$(run -d t -Atc "select (to_regclass('public.admin_cert_packet_template') is null)::text || ' ' || (select count(*) from pg_proc where proname = 'admin_cert_packet_template_stamp') || ' ' || (select count(*) from information_schema.columns where table_name='admin_cert_file' and column_name in ('kind','note','removed_at','removed_by','removed_reason')) || ' ' || (to_regprocedure('public.is_exec_projects_access()') is not null)::text || ' ' || (to_regprocedure('public.is_admin_cert_access()') is not null)::text")" = "true 0 0 true true" ] || { echo "FAIL: rollback left the wrong state"; exit 1; }
run -d t -q -c "delete from admin_cert_file where file_name='x.pdf'" >/dev/null
[ "$(fp)" = "$BEFORE" ] && echo "PASS  after the rollback file: policies, both trigger functions, the index, columns, constraints, column grants and the ticks fingerprint equal the state before the migration" || { echo "FAIL: state after rollback differs from before"; exit 1; }
run -d t -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null && echo "PASS  the migration applies again after the rollback"
echo "LOCAL PRE-FLIGHT PASSED"
