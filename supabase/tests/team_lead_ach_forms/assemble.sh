#!/usr/bin/env bash
# Builds the rolled-back live proof for 20261217050000_team_lead_home_director_ach_forms.sql.
# One batch: begin; migration function bodies; DO block that ends in RAISE EXCEPTION with the report.
# Wrong PIN only, nothing persists. Usage: bash assemble.sh > proof.sql
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mig="$(ls "$here"/../../migrations/*_team_lead_home_director_ach_forms.sql)"
body="$(grep -v '^\s*--' "$mig" | grep -vE '^\s*(revoke|grant|notify)\b')"
cat <<SQL
begin;
$body
do \$\$
declare r record; rep text := ''; rach uuid; res_id uuid; sach uuid; stf uuid; a text; b text; c text; d text; e text; f text;
begin
  select id, resident_id into rach, res_id from resident_document where document_type = 'ach_cc_form' limit 1;
  select id, staff_id into sach, stf from staff_sensitive_document where doc_type = 'ach' limit 1;
  for r in select * from (values
    ('team_lead','89ee67c1-c54a-499b-856b-17b54e37dea9'),
    ('home_director','56e8c703-491b-4d22-98b5-cb982d92dd1a'),
    ('exec_director','7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
    ('placement_agent','cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b'),
    ('overseer','bfbe687a-fc4e-4089-a85c-ed788e33f0f2')) as t(label, uid) loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.uid, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    begin a := public.can_open_pin_locked_doc('ach_cc_form')::text; exception when others then a := 'EXC '||sqlstate; end;
    begin b := public.can_open_pin_locked_doc('ach')::text; exception when others then b := 'EXC '||sqlstate; end;
    begin c := coalesce(public.verify_sensitive_doc_pin('999999','view',res_id,rach)->>'error','OPEN'); exception when others then c := 'EXC '||sqlstate; end;
    begin d := coalesce(public.verify_sensitive_doc_pin('999999','view',null,sach)->>'error','OPEN'); exception when others then d := 'EXC '||sqlstate; end;
    begin e := coalesce(public.verify_sensitive_doc_pin('999999','upload',res_id,null)->>'error','OPEN'); exception when others then e := 'EXC '||sqlstate; end;
    begin f := public.can_open_pin_locked_doc('other_type')::text; exception when others then f := 'EXC '||sqlstate; end;
    execute 'reset role';
    rep := rep || r.label||': ach_cc_form='||a||' ach='||b||' resident_view='||c||' staff_view='||d||' resident_upload='||e||' unknown_type='||f||E'\n';
  end loop;
  raise exception E'PROOF REPORT (rolled back)\n%', rep;
end \$\$;
rollback;
SQL
