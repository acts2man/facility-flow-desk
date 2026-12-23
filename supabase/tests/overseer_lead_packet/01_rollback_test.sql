-- Rolled-back proof for 20261216082000_overseer_lead_packet.sql. Run the migration text first in the same call.
-- Always ends in RAISE EXCEPTION, so nothing is kept.
do $proof$
declare
  v_ov    uuid := (select up.id from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                    where fa.assigned_role = 'home_overseer' and up.is_active order by up.id limit 1);
  v_cg    uuid := (select up.id from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                    where fa.assigned_role = 'caregiver' and up.is_active order by up.id limit 1);
  v_lead  uuid := (select id from public.lead where converted_resident_id is null order by created_at desc limit 1);
  v_other uuid := '56d52bb3-95a4-49ca-b613-052773a2bc58';
  v_name  text; v_name2 text; v_b boolean; v_n int; v_fail int := 0; v_out text := '';
begin
  v_name  := v_lead::text || '/zz-proof-lic604.docx';
  v_name2 := v_lead::text || '/zz-proof-referral.pdf';
  insert into public.lead_document (lead_id, document_type, document_name, file_url)
  values (v_lead, 'lic_604a', 'ZZ proof 604', 'https://x.supabase.co/storage/v1/object/public/resident-documents/' || v_name),
         (v_lead, 'mc_referral', 'ZZ proof referral', 'https://x.supabase.co/storage/v1/object/public/resident-documents/' || v_name2);

  -- 1. overseer: may generate; may open the packet file; may NOT open the referral file; sees only the packet row
  perform set_config('request.jwt.claims', json_build_object('sub', v_ov, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  set local role authenticated;
  v_b := public.can_generate_lead_packet();
  if v_b then v_out := v_out || 'PASS overseer may generate; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL overseer generate; '; end if;
  if public.overseer_can_read_object('resident-documents', v_name) then v_out := v_out || 'PASS overseer opens packet file; ';
  else v_fail := v_fail + 1; v_out := v_out || 'FAIL packet file; '; end if;
  if not public.overseer_can_read_object('resident-documents', v_name2) then v_out := v_out || 'PASS overseer cannot open referral file; ';
  else v_fail := v_fail + 1; v_out := v_out || 'FAIL referral file open; '; end if;
  if not public.overseer_can_read_object('resident-documents', v_other::text || '/anything.pdf') then v_out := v_out || 'PASS random lead folder refused; ';
  else v_fail := v_fail + 1; v_out := v_out || 'FAIL random folder; '; end if;
  select count(*) into v_n from public.lead_document where lead_id = v_lead and document_name like 'ZZ proof%';
  if v_n = 1 then v_out := v_out || 'PASS overseer sees only the packet row; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL rows ' || v_n || '; '; end if;
  reset role;

  -- 2. caregiver: still may not generate
  if v_cg is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', v_cg, 'role', 'authenticated', 'aal', 'aal2')::text, true);
    set local role authenticated;
    if not public.can_generate_lead_packet() then v_out := v_out || 'PASS caregiver refused; ';
    else v_fail := v_fail + 1; v_out := v_out || 'FAIL caregiver allowed; '; end if;
    reset role;
  end if;

  raise exception 'ROLLED BACK: % failed. %', v_fail, v_out;
end $proof$;
