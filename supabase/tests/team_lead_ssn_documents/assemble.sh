#!/usr/bin/env bash
# Builds the live proof for migration 20261211130500_team_lead_ssn_documents.sql as
# SEVERAL SHORT batches, one login group each. Every batch is
#   begin; <the migration's function bodies>; <one probe staff W-9 row>; <DO block>; rollback;
# and the DO block ends in RAISE EXCEPTION with the report, so nothing persists even if the
# rollback line is skipped. No row is deleted, no PIN row is reset, the only DDL is the
# migration's own CREATE OR REPLACE inside the rollback. Usage:
#   bash assemble.sh <outdir>      -> <outdir>/group_{team_leads,docs_seats,non_seats}.sql
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mig="$(ls "$here"/../../migrations/*_team_lead_ssn_documents.sql)"
out="${1:?outdir}"; mkdir -p "$out"
# function bodies only: drop comment lines and the revoke / grant / notify lines
body="$(grep -v '^\s*--' "$mig" | grep -vE '^\s*(revoke|grant|notify)\b')"

emit() { # name, values-list
  cat > "$out/group_$1.sql" <<SQL
begin;
$body
insert into staff_sensitive_document (staff_id, doc_type, storage_path, original_file_name, content_type, size_bytes, uploaded_by_email)
  select staff_id, 'w9', 'proof/' || gen_random_uuid() || '.pdf', null, 'application/pdf', 1, 'proof@invalid'
  from staff_sensitive_document where doc_type = 'ach' limit 1;
do \$\$
declare r record; rep text := ''; ssc uuid; chm uuid; w9 uuid; ach uuid; rach uuid; res_id uuid; stf uuid;
  a text; b text; c text; d text; e text; lt text; lr text; ty text;
  t_ssc text := 'social_security_card'; t_chm text := 'cheema_packet';
begin
  select id, resident_id into ssc, res_id from resident_document where document_type = t_ssc limit 1;
  select id into chm from resident_document where document_type = t_chm limit 1;
  select id, staff_id into w9, stf from staff_sensitive_document where doc_type = 'w9' limit 1;
  select id into ach from staff_sensitive_document where doc_type = 'ach' limit 1;
  select id into rach from resident_document where document_type = 'ach_cc_form' limit 1;
  for r in select * from (values $2) as t(label, uid) loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.uid, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    -- Cheema / SS Card: the PIN gate their link calls (verify_ssn_pin); a wrong PIN, so nobody unlocks anything
    begin a := coalesce(public.verify_ssn_pin('999999', res_id, ssc, null)->>'error', 'OPEN'); exception when others then a := 'EXC ' || sqlstate; end;
    begin b := coalesce(public.verify_ssn_pin('999999', res_id, chm, null)->>'error', 'OPEN'); exception when others then b := 'EXC ' || sqlstate; end;
    -- staff W-9 / staff ACH / resident ACH-CC form: the gate the edge function calls
    begin c := coalesce(public.verify_sensitive_doc_pin('999999', 'view', null, w9)->>'error', 'OPEN'); exception when others then c := 'EXC ' || sqlstate; end;
    begin d := coalesce(public.verify_sensitive_doc_pin('999999', 'view', null, ach)->>'error', 'OPEN'); exception when others then d := 'EXC ' || sqlstate; end;
    begin e := coalesce(public.verify_sensitive_doc_pin('999999', 'view', res_id, rach)->>'error', 'OPEN'); exception when others then e := 'EXC ' || sqlstate; end;
    begin
      lr := public.staff_sensitive_docs_list(stf)::text;
      lt := coalesce(public.staff_sensitive_docs_list(stf)->>'error', 'list ok doc_types=' || (public.staff_sensitive_docs_list(stf)->'doc_types')::text
            || ' row_types=' || coalesce((select string_agg(distinct x->>'doc_type', ',') from jsonb_array_elements(public.staff_sensitive_docs_list(stf)->'docs') x), 'none'));
    exception when others then lt := 'EXC ' || sqlstate; end;
    ty := (select string_agg(t || '=' || case when public.can_open_pin_locked_doc(t) then 'Y' else 'n' end, ' ')
             from unnest(array[t_ssc, t_chm, 'w9', 'ach', 'ach_cc_form']) t);
    execute 'reset role';
    rep := rep || E'\n' || r.label
      || ' | SSCard=' || a || ' | Cheema=' || b || ' | StaffW9=' || c || ' | StaffACH=' || d || ' | ResidentACHCC=' || e
      || ' | staff list: ' || lt || ' | can_open_pin_locked_doc: ' || ty;
  end loop;
  raise exception E'PROOF REPORT (rolled back)%', rep;
end \$\$;
rollback;
SQL
}

emit team_leads "('team_lead_1','89ee67c1-c54a-499b-856b-17b54e37dea9'), ('team_lead_2','00e331ef-95d2-4d7a-bed9-96900b569ccf')"
emit docs_seats "('rsc','2d118e7e-a3c5-43d1-930e-699a13c570e0'), ('office_manager','4e2c7f9b-da59-41a4-80e8-711fcaf3c0de'), ('exec_director_1','7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'), ('exec_director_2','d3010beb-6d93-410c-a540-d596848d8e50'), ('exec_director_3','1648296e-5654-48ce-b713-6ebe983aa84a'), ('app_manager','41e48971-5109-4b7f-b81c-02177f6cf06a'), ('accounting_manager','115f6bc1-ba33-400d-9dc2-c4a0e1c842e0')"
emit non_seats "('placement_agent_1','cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b'), ('placement_agent_2','56359539-a9af-4918-92ba-e794e1e776f8'), ('home_overseer','bfbe687a-fc4e-4089-a85c-ed788e33f0f2'), ('home_admin','06e47972-6378-461c-8706-4d1204a95267'), ('home_director','56e8c703-491b-4d22-98b5-cb982d92dd1a')"
