#!/usr/bin/env bash
# MUTATION CHECK, throwaway cluster only: each line below breaks the migration in one way, and the proof batch must then
# report at least one FAIL. If a broken migration still gave "0 FAIL", the proof would be proving nothing.
#   bash supabase/tests/admin_cert_files/mutate_local.sh
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../.." && pwd)"
T="$REPO/supabase/tests/admin_cert_files"
SRC="$(ls "$REPO"/supabase/migrations/*_admin_certificate_files.sql)"
TMP="$(mktemp -d)"; chmod a+rx "$TMP"; trap 'rm -rf "$TMP"' EXIT
bad=0; n=0
mutate() { # name, python expression turning s into the mutant
  n=$((n+1))
  python3 -I -c "
import sys
s = open(sys.argv[1]).read(); t = $2
assert t != s, 'mutation did not change the file'
open(sys.argv[2], 'w').write(t)" "$SRC" "$TMP/m.sql"
  chmod a+r "$TMP/m.sql"
  out="$(ADMIN_CERT_FILES_MIG="$TMP/m.sql" ONLY_BATCH=1 bash "$T/run_local.sh" 2>&1 || true)"
  fails="$(printf '%s\n' "$out" | grep -c '^FAIL  ' || true)"
  if [ "$fails" -ge 1 ] || ! printf '%s\n' "$out" | grep -q '^checks: '; then echo "CAUGHT   $1  ($fails FAIL line(s)$(printf '%s\n' "$out" | grep -q '^checks: ' || echo ', batch stopped'))"
  else echo "MISSED   $1"; bad=1; fi
}
mutate "bucket created public"                         "s.replace(\"'admin-certificate-files', false,\", \"'admin-certificate-files', true,\").replace('set public = false,', 'set public = true,')"
mutate "bucket limit 50 MB"                            "s.replace(\"false, 10485760, array\", \"false, 52428800, array\")"
mutate "bucket also allows image/gif"                  "s.replace(\"array['application/pdf', 'image/png', 'image/jpeg'])\", \"array['application/pdf', 'image/png', 'image/jpeg', 'image/gif'])\")"
mutate "storage read policy without the gate"          "s.replace(\"using (bucket_id = 'admin-certificate-files' and (select public.is_admin_cert_access()));\", \"using (bucket_id = 'admin-certificate-files');\")"
mutate "storage add policy without the gate"           "s.replace(\"with check (bucket_id = 'admin-certificate-files' and (select public.is_admin_cert_access()));\", \"with check (bucket_id = 'admin-certificate-files');\")"
mutate "a storage change policy is added"              "s.replace(\"notify pgrst\", \"create policy zz_upd on storage.objects for update to authenticated using (bucket_id = 'admin-certificate-files' and (select public.is_admin_cert_access()));\\nnotify pgrst\")"
mutate "a storage removal policy is added"             "s.replace(\"notify pgrst\", \"create policy zz_del on storage.objects for delete to authenticated using (bucket_id = 'admin-certificate-files' and (select public.is_admin_cert_access()));\\nnotify pgrst\")"
mutate "table read policy open to every login"         "s.replace(\"for select to authenticated using ((select public.is_admin_cert_access()));\", \"for select to authenticated using (true);\")"
mutate "table add policy open to every login"          "s.replace(\"for insert to authenticated with check ((select public.is_admin_cert_access()));\", \"for insert to authenticated with check (true);\")"
mutate "row security never enabled"                    "s.replace(\"alter table public.admin_cert_file enable row level security;\", \"\")"
mutate "the revoke is missing (anon keeps defaults)"   "s.replace(\"revoke all on public.admin_cert_file from public, anon, authenticated;\", \"\")"
mutate "full-row UPDATE granted"                       "s.replace(\"grant update (is_current, replaced_at) on\", \"grant update on\").replace(\"if (new.id, new.certificate_id\", \"if false and (new.id, new.certificate_id\")"
mutate "DELETE granted with a policy"                  "s.replace(\"notify pgrst\", \"grant delete on public.admin_cert_file to authenticated;\\ncreate policy zz_d on public.admin_cert_file for delete to authenticated using ((select public.is_admin_cert_access()));\\nnotify pgrst\")"
mutate "no one-current-file index"                     "s.replace(\"create unique index admin_cert_file_one_current_per_certificate on public.admin_cert_file (certificate_id) where is_current;\", \"\")"
mutate "insert stamp trigger missing"                  "s.replace(\"create trigger admin_cert_file_stamp before insert on public.admin_cert_file\\n  for each row execute function public.admin_cert_file_stamp();\", \"\")"
mutate "replace-only trigger missing"                  "s.replace(\"create trigger admin_cert_file_replace_only before update on public.admin_cert_file\\n  for each row execute function public.admin_cert_file_replace_only();\", \"\")"
mutate "a replaced file can be brought back"           "s.replace(\"if not old.is_current or new.is_current is not false then\", \"if false then\")"
mutate "path may sit in another certificate's folder"  "s.replace(\"check (length(storage_path) > 37 and left(storage_path, 37) = certificate_id::text || '/'),\", \"check (length(storage_path) > 37),\")"
mutate "certificate_file_url is removed"               "s.replace(\"notify pgrst\", \"alter table public.admin_certificate drop column certificate_file_url;\\nnotify pgrst\")"
mutate "the gate function is redefined wider"          "s.replace(\"notify pgrst\", \"create or replace function public.is_admin_cert_access() returns boolean language sql stable security definer set search_path = public, pg_temp as \$f\$ select auth.uid() is not null \$f\$;\\nnotify pgrst\")"
echo "$n mutations run"
[ "$bad" = 0 ] && echo "EVERY MUTATION WAS CAUGHT" || { echo "AT LEAST ONE MUTATION WAS MISSED"; exit 1; }
