#!/usr/bin/env bash
# MUTATION CHECK, throwaway cluster only: each line breaks the migration in one way; the proof batch must then report at
# least one FAIL (or stop). If a broken migration still gave "0 FAIL", the proof would be proving nothing.
#   bash supabase/tests/admin_cert_file_kinds/mutate_local.sh
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../.." && pwd)"
T="$REPO/supabase/tests/admin_cert_file_kinds"
SRC="$(ls "$REPO"/supabase/migrations/*_admin_cert_file_kinds_and_remove.sql)"
TMP="$(mktemp -d)"; chmod a+rx "$TMP"; trap 'rm -rf "$TMP"' EXIT
bad=0; n=0
mutate() {
  n=$((n+1))
  python3 -I -c "
import sys
s = open(sys.argv[1]).read(); t = $2
assert t != s, 'mutation did not change the file'
open(sys.argv[2], 'w').write(t)" "$SRC" "$TMP/m.sql"
  chmod a+r "$TMP/m.sql"
  out="$(ADMIN_CERT_KINDS_MIG="$TMP/m.sql" ONLY_BATCH=1 bash "$T/run_local.sh" 2>&1 || true)"
  fails="$(printf '%s\n' "$out" | grep -c '^FAIL  ' || true)"
  if [ "$fails" -ge 1 ] || ! printf '%s\n' "$out" | grep -q '^checks: '; then echo "CAUGHT   $1  ($fails FAIL line(s)$(printf '%s\n' "$out" | grep -q '^checks: ' || echo ', batch stopped'))"
  else echo "MISSED   $1"; bad=1; fi
}
mutate "Remove function skips the executive check"         "s.replace(\"if auth.uid() is null or not public.is_exec_projects_access() then\n    raise exception 'Only an Executive Director or App Manager can remove a certificate document.'\", \"if auth.uid() is null then\n    raise exception 'Only an Executive Director or App Manager can remove a certificate document.'\").replace(\"or not public.is_exec_projects_access() then\n        raise\", \"then\n        raise\")"
mutate "Remove function uses the five-seat gate"           "s.replace(\"if auth.uid() is null or not public.is_exec_projects_access() then\", \"if auth.uid() is null or not public.is_admin_cert_access() then\").replace(\"or not public.is_exec_projects_access() then\n        raise\", \"or not public.is_admin_cert_access() then\n        raise\")"
mutate "trigger drops the current_user test"               "s.replace(\"if current_user = 'authenticated'\n         or coalesce\", \"if coalesce\")"
mutate "trigger drops the flag test"                       "s.replace(\"         or coalesce(current_setting('app.admin_cert_file_remove', true), '') <> 'on'\n\", \"\")"
mutate "trigger lets a removed row change"                 "s.replace(\"    if old.removed_at is not null then\n      raise exception 'A removed certificate document cannot be brought back or changed.' using errcode = '42501';\n    end if;\n\", \"\")"
mutate "removed_* granted to the browser"                  "s.replace(\"-- ── 6. Reload\", \"grant update (removed_at, removed_by, removed_reason) on public.admin_cert_file to authenticated;\n-- ── 6. Reload\")"
mutate "kind and note editable"                            "s.replace(\"old.uploaded_at, old.kind, old.note)\", \"old.uploaded_at, new.kind, new.note)\").replace(\"-- ── 6. Reload\", \"grant update (kind, note) on public.admin_cert_file to authenticated;\n-- ── 6. Reload\")"
mutate "one-current index for every kind"                  "s.replace(\"where is_current and kind = 'certificate';\", \"where is_current;\")"
mutate "removed row still counts as current"               "s.replace(\"      new.is_current     := false;\n      new.replaced_at    := old.replaced_at;\", \"      new.replaced_at    := old.replaced_at;\").replace(\"check (is_current = (replaced_at is null and removed_at is null));\", \"check (is_current = (replaced_at is null) or removed_at is not null);\")"
mutate "removed rows readable by all five seats"           "s.replace(\"using ((select public.is_admin_cert_access()) and (removed_at is null or (select public.is_exec_projects_access())));\", \"using ((select public.is_admin_cert_access()));\")"
mutate "insert keeps forged removed_*"                     "s.replace(\"    new.removed_at     := null;\n    new.removed_by     := null;\n    new.removed_reason := null;\n\", \"\")"
mutate "Remove function open to anon"                      "s.replace(\"revoke all on function public.admin_cert_file_remove(uuid, text) from public, anon;\", \"grant execute on function public.admin_cert_file_remove(uuid, text) to anon;\")"
mutate "reason length not checked"                         "s.replace(\"if length(v_reason) < 5 or length(v_reason) > 200 then\", \"if false then\").replace(\"check (removed_reason is null or (length(removed_reason) between 5 and 200 and removed_reason = btrim(removed_reason))),\", \"check (true),\")"
mutate "removed_by not stamped by the database"            "s.replace(\"      new.removed_by     := public.effective_actor_uuid(auth.uid());\n\", \"\")"
mutate "a storage removal policy is added"                 "s.replace(\"-- ── 6. Reload\", \"create policy zz_del on storage.objects for delete to authenticated using (bucket_id = 'admin-certificate-files');\n-- ── 6. Reload\")"
mutate "kind backfill left NULL-able"                      "s.replace(\"add column kind           text not null default 'certificate',\", \"add column kind           text,\")"
echo "$n mutations run"
[ "$bad" = 0 ] && echo "EVERY MUTATION WAS CAUGHT" || { echo "AT LEAST ONE MUTATION WAS MISSED"; exit 1; }
