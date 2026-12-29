#!/usr/bin/env bash
# MUTATION CHECK, throwaway cluster only: each line below breaks the migration in one way, and the proof batch must then
# report at least one FAIL (or stop). If a broken migration still gave "0 FAIL", the proof would be proving nothing.
#   bash supabase/tests/admin_cert_docs_checklist/mutate_local.sh
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../.." && pwd)"
T="$REPO/supabase/tests/admin_cert_docs_checklist"
SRC="$(ls "$REPO"/supabase/migrations/*_admin_cert_docs_and_checklist.sql)"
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
  out="$(ADMIN_CERT_DOCS_MIG="$TMP/m.sql" ONLY_BATCH=1 bash "$T/run_local.sh" 2>&1 || true)"
  fails="$(printf '%s\n' "$out" | grep -c '^FAIL  ' || true)"
  if [ "$fails" -ge 1 ] || ! printf '%s\n' "$out" | grep -q '^checks: '; then echo "CAUGHT   $1  ($fails FAIL line(s)$(printf '%s\n' "$out" | grep -q '^checks: ' || echo ', batch stopped'))"
  else echo "MISSED   $1"; bad=1; fi
}
# Two layers guard removal: the trigger (executives only) and the read policy (a non-executive cannot see a removed row, so a
# row she removes fails row security). Each layer alone is masked by the other, so each is mutated TOGETHER with its twin.
mutate "removal not limited to executives (trigger AND read policy)" "s.replace('if not (select public.is_exec_projects_access()) then', 'if false then').replace(' and (removed_at is null or (select public.is_exec_projects_access()))', '')"
mutate "a removed row is readable by every seat"            "s.replace(' and (removed_at is null or (select public.is_exec_projects_access()))', '')"
mutate "a removed row can still be updated (policy)"        "s.replace('using ((select public.is_admin_cert_access()) and removed_at is null)', 'using ((select public.is_admin_cert_access()))')"
mutate "a removed row can be changed (trigger AND update policy)" "s.replace('if old.removed_at is not null then', 'if false then').replace('using ((select public.is_admin_cert_access()) and removed_at is null)', 'using ((select public.is_admin_cert_access()))')"
mutate "removed_at can be named by the browser"             "s.replace('grant update (removed_reason) on public.admin_cert_file to authenticated;', 'grant update (removed_reason, removed_at, removed_by) on public.admin_cert_file to authenticated;')"
mutate "one-current index applies to every kind"            "s.replace(\"where is_current and kind = 'certificate' and removed_at is null;\", 'where is_current and removed_at is null;')"
mutate "removed certificate still counts as current"        "s.replace(\"where is_current and kind = 'certificate' and removed_at is null;\", \"where is_current and kind = 'certificate';\")"
mutate "one-current index missing"                          "s.replace('create unique index admin_cert_file_one_current_certificate', 'create index admin_cert_file_one_current_certificate')"
mutate "template insert open to all five seats"             "s.replace('for insert to authenticated with check ((select public.is_exec_projects_access()));', 'for insert to authenticated with check ((select public.is_admin_cert_access()));')"
mutate "template update open to all five seats"             "s.replace('with check ((select public.is_exec_projects_access()));\n\n-- Seed', 'with check ((select public.is_admin_cert_access()));\n\n-- Seed')"
mutate "template delete granted with a policy"              "s.replace('notify pgrst', 'grant delete on public.admin_cert_packet_template to authenticated;\ncreate policy zz_d on public.admin_cert_packet_template for delete to authenticated using ((select public.is_exec_projects_access()));\nnotify pgrst')"
mutate "item_key is updatable"                              "s.replace('grant update (label, sort_order, hidden) on', 'grant update (item_key, label, sort_order, hidden) on')"
mutate "kind list accepts another value"                    "s.replace(\"'mailing_receipt', 'other')\", \"'mailing_receipt', 'other', 'invoice')\")"
mutate "seed is missing one item"                           "s.replace(\"  ('renewal', 'double_hours_if_expired', 'Double hours (if expired)', 50)\", \"  ('renewal', 'zz_other', 'Zz other', 50)\")"
mutate "seed label differs"                                 "s.replace(\"'Proof of 40 hours'\", \"'Proof of forty hours'\")"
mutate "client item_key is kept"                            "s.replace('new.item_key   := v_key;', 'new.item_key   := coalesce(nullif(new.item_key, \\'\\'), v_key);')"
mutate "item_key may change on update (trigger AND column grant)" "s.replace('if (new.id, new.kind, new.item_key, new.created_at) is distinct from', 'if false and (new.id, new.kind, new.item_key, new.created_at) is distinct from').replace('grant update (label, sort_order, hidden) on', 'grant update (item_key, label, sort_order, hidden) on')"
mutate "removed_by is not stamped"                          "s.replace('new.removed_by := public.effective_actor_uuid(auth.uid());', 'null;')"
mutate "insert keeps a forged removal"                      "s.replace('    new.removed_reason := null;\n  end if;\n  return new;', '  end if;\n  return new;')"
mutate "reason minimum 1 character"                         "s.replace('between 5 and 200', 'between 1 and 200')"
mutate "note limit 500"                                     "s.replace('length(btrim(note)) between 1 and 200', 'length(btrim(note)) between 1 and 500')"
mutate "remove and replace allowed together"                "s.replace('if new.is_current is distinct from old.is_current or new.replaced_at is distinct from old.replaced_at then', 'if false then')"
mutate "kind / note editable (trigger AND column grant)"    "s.replace(', new.kind, new.note)', ')').replace(', old.kind, old.note)', ')').replace('grant update (removed_reason) on public.admin_cert_file to authenticated;', 'grant update (removed_reason, kind, note) on public.admin_cert_file to authenticated;')"
mutate "a storage change policy is added"                   "s.replace('notify pgrst', \"create policy zz_upd on storage.objects for update to authenticated using (bucket_id = 'admin-certificate-files' and (select public.is_admin_cert_access()));\nnotify pgrst\")"
mutate "a storage removal policy is added"                  "s.replace('notify pgrst', \"create policy zz_del on storage.objects for delete to authenticated using (bucket_id = 'admin-certificate-files' and (select public.is_admin_cert_access()));\nnotify pgrst\")"
mutate "anon can read the template"                         "s.replace('notify pgrst', 'grant select on public.admin_cert_packet_template to anon;\nnotify pgrst')"
mutate "template row security off"                          "s.replace('alter table public.admin_cert_packet_template enable row level security;', '')"
mutate "template readable by every signed-in login"         "s.replace('for select to authenticated using ((select public.is_admin_cert_access()));\ncreate policy admin_cert_packet_template_insert', 'for select to authenticated using (true);\ncreate policy admin_cert_packet_template_insert')"
mutate "ticks are changed by the migration"                 "s.replace('notify pgrst', \"update public.admin_cert_packet_item set done = not done;\nnotify pgrst\")"
mutate "the gate function is redefined wider"               "s.replace('notify pgrst', \"create or replace function public.is_exec_projects_access() returns boolean language sql stable security definer set search_path = public, pg_temp as \$f\$ select auth.uid() is not null \$f\$;\nnotify pgrst\")"
echo "$n mutations run"
[ "$bad" = 0 ] && echo "EVERY MUTATION WAS CAUGHT" || { echo "AT LEAST ONE MUTATION WAS MISSED"; exit 1; }
