-- Proof for 20261215210000_mc_lt_wrap_packet_send.sql. Run on live AFTER the migration text, in ONE call; it always
-- ends in RAISE EXCEPTION, so the migration and every row written here roll back. Assembled by 04_assemble.sh.
do $proof$
declare
  v_lead   uuid := '157b1955-0485-4c00-897a-138f4780416f';   -- MC-LT lead at Submit Wrap Packet (live 2026-12-15)
  v_pa     uuid := '56359539-a9af-4918-92ba-e794e1e776f8';   -- an active placement agent
  v_res    uuid := 'e644a142-14b9-4d62-ba47-42cc3a7721d3';   -- an active resident with no wrap packet flag
  v_602 uuid; v_rate uuid; v_poi uuid; v_poi2 uuid; v_ref uuid;
  v_g1 uuid := gen_random_uuid(); v_g2 uuid := gen_random_uuid();
  v_r jsonb; v_fail int := 0; v_pass int := 0; v_msg text := '';
  v_ref_before jsonb; v_ref_after jsonb;
begin
  -- A. constraints accept the new values
  perform 1 from pg_constraint where conname = 'mc_lt_send_log_kind_check' and pg_get_constraintdef(oid) like '%wrap%';
  if found then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' A1'; end if;
  perform 1 from pg_constraint where conname = 'mc_lt_track_event_type_check' and pg_get_constraintdef(oid) like '%mc_score_completed%';
  if found then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' A2'; end if;

  insert into lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
  values (v_lead, 'lic_602', '602.pdf', 'https://x/storage/v1/object/public/resident-documents/' || v_lead || '/1-602.pdf', now())
  returning id into v_602;
  insert into lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
  values (v_lead, 'rate_justification', 'rate.pdf', 'https://x/storage/v1/object/public/resident-documents/' || v_lead || '/2-rate.pdf', now())
  returning id into v_rate;
  insert into lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
  values (v_lead, 'poi_charity_letter', 'bank1.pdf', 'https://x/storage/v1/object/public/resident-documents/' || v_lead || '/3-bank1.pdf', now())
  returning id into v_poi;
  insert into lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
  values (v_lead, 'poi_charity_letter', 'bank2.pdf', 'https://x/storage/v1/object/public/resident-documents/' || v_lead || '/4-bank2.pdf', now())
  returning id into v_poi2;
  insert into lead_document (lead_id, document_type, document_name, file_url, uploaded_at)
  values (v_lead, 'mc_referral', 'ref.pdf', 'https://x/storage/v1/object/public/resident-documents/' || v_lead || '/5-ref.pdf', now())
  returning id into v_ref;

  -- referral dry run BEFORE any wrap send (baseline)
  v_ref_before := mc_lt_record_referral_send(v_lead, v_pa, 'n@x.com', '{}', null, 's', 'b', null, array[v_ref], array['ref.pdf'],
                    null, false, false, 'n@x.com', '{}', gen_random_uuid(), 1, 1, true);

  -- B. one email with only the 602 is refused (missing the other two)
  begin
    perform mc_lt_record_wrap_send(v_lead, v_pa, 'n@x.com', '{}', null, 's', 'b', null, array[v_602], array['602.pdf'],
              null, false, false, 'n@x.com', '{}', gen_random_uuid(), 1, 1, true);
    v_fail := v_fail + 1; v_msg := v_msg || ' B(not refused)';
  exception when others then
    if sqlerrm like '%Missing: rate_justification, poi_charity_letter%' then v_pass := v_pass + 1;
    else v_fail := v_fail + 1; v_msg := v_msg || ' B(' || sqlerrm || ')'; end if;
  end;

  -- C. a referral document cannot ride in a wrap send
  begin
    perform mc_lt_record_wrap_send(v_lead, v_pa, 'n@x.com', '{}', null, 's', 'b', null, array[v_ref], array['ref.pdf'],
              null, false, false, 'n@x.com', '{}', gen_random_uuid(), 1, 1, true);
    v_fail := v_fail + 1; v_msg := v_msg || ' C';
  exception when others then
    if sqlerrm like '%not a Wrap packet document of this lead%' then v_pass := v_pass + 1;
    else v_fail := v_fail + 1; v_msg := v_msg || ' C(' || sqlerrm || ')'; end if;
  end;

  -- D. a non-track role is refused
  begin
    perform mc_lt_record_wrap_send(v_lead, gen_random_uuid(), 'n@x.com', '{}', null, 's', 'b', null, array[v_602], array['602.pdf'],
              null, false, false, 'n@x.com', '{}', gen_random_uuid(), 1, 1, true);
    v_fail := v_fail + 1; v_msg := v_msg || ' D';
  exception when insufficient_privilege then v_pass := v_pass + 1;
  end;

  -- E. a two-email real send: email 1 does not stamp, email 2 does
  v_r := mc_lt_record_wrap_send(v_lead, v_pa, 'n@x.com', array['a@x.com'], 'r@x.com', 'MC WRAP PACKET - T (1 of 2)', 'b', null,
           array[v_602], array['602.pdf'], 'm1', false, false, 'n@x.com', array['a@x.com'], v_g1, 1, 2, false);
  if (v_r->>'stamped')::boolean = false and (select wrap_submitted_at from mc_lt_track where lead_id = v_lead) is null
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' E1'; end if;
  v_r := mc_lt_record_wrap_send(v_lead, v_pa, 'n@x.com', array['a@x.com'], 'r@x.com', 'MC WRAP PACKET - T (2 of 2)', 'b', null,
           array[v_rate, v_poi, v_poi2], array['rate.pdf','bank1.pdf','bank2.pdf'], 'm2', false, false, 'n@x.com', array['a@x.com'], v_g1, 2, 2, false);
  if (v_r->>'stamped')::boolean and (select wrap_submitted_by from mc_lt_track where lead_id = v_lead) is not null
     and (select count(*) from mc_lt_send_log where send_group = v_g1 and kind = 'wrap') = 2
     and (select count(*) from mc_lt_track_event e join mc_lt_track t on t.id = e.track_id where t.lead_id = v_lead and e.event_type = 'wrap_sent') = 2
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' E2'; end if;

  -- F. a second real send without Resend is refused; with Resend it is allowed (dry run)
  begin
    perform mc_lt_record_wrap_send(v_lead, v_pa, 'n@x.com', '{}', null, 's', 'b', null, array[v_602, v_rate, v_poi], array['a','b','c'],
              null, false, false, 'n@x.com', '{}', v_g2, 1, 1, true);
    v_fail := v_fail + 1; v_msg := v_msg || ' F1';
  exception when unique_violation then v_pass := v_pass + 1;
  end;
  v_r := mc_lt_record_wrap_send(v_lead, v_pa, 'n@x.com', '{}', null, 's', 'b', null, array[v_602, v_rate, v_poi], array['a','b','c'],
           null, false, true, 'n@x.com', '{}', v_g2, 1, 1, true);
  if (v_r->>'is_resend')::boolean and not (v_r->>'would_stamp')::boolean then v_pass := v_pass + 1;
  else v_fail := v_fail + 1; v_msg := v_msg || ' F2'; end if;

  -- G. the wrap send does not make the referral look already sent
  v_ref_after := mc_lt_record_referral_send(v_lead, v_pa, 'n@x.com', '{}', null, 's', 'b', null, array[v_ref], array['ref.pdf'],
                    null, false, false, 'n@x.com', '{}', gen_random_uuid(), 1, 1, true);
  if v_ref_after->'is_resend' = v_ref_before->'is_resend' and (v_ref_after->>'is_resend')::boolean = false
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' G'; end if;

  -- H. the MasterCare Score check-off as the placement agent
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  begin
    perform mc_lt_record_mc_score(v_lead, now() + interval '1 day', false);
    v_fail := v_fail + 1; v_msg := v_msg || ' H1';
  exception when others then
    if sqlerrm like '%cannot be in the future%' then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' H1(' || sqlerrm || ')'; end if;
  end;
  v_r := mc_lt_record_mc_score(v_lead, timestamptz '2026-12-14 10:30:00-08', false);
  if (select mc_score_completed_at from mc_lt_track where lead_id = v_lead) = timestamptz '2026-12-14 10:30:00-08'
     and (select mc_score_completed_by from mc_lt_track where lead_id = v_lead) is not null
     and (v_r->'track'->>'mc_score_completed_at') is not null
     and exists (select 1 from mc_lt_track_event e join mc_lt_track t on t.id = e.track_id
                  where t.lead_id = v_lead and e.event_type = 'mc_score_completed' and e.notes like '%Dec 14, 2026 10:30 AM PT')
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' H2'; end if;
  -- a lead whose track is not at the wrap stage is refused
  begin
    perform mc_lt_record_mc_score('15f784b0-6454-4712-bfcb-90e68bfdc0a9', null, true);
    v_fail := v_fail + 1; v_msg := v_msg || ' H3';
  exception when others then
    if sqlerrm like '%Submit Wrap Packet stage%' then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' H3(' || sqlerrm || ')'; end if;
  end;
  perform set_config('request.jwt.claims', '', true);

  -- I. grants
  if not has_function_privilege('authenticated', 'public.mc_lt_record_wrap_send(uuid, uuid, text, text[], text, text, text, text, uuid[], text[], text, boolean, boolean, text, text[], uuid, integer, integer, boolean)', 'execute')
     and not has_function_privilege('anon', 'public.mc_lt_record_wrap_send(uuid, uuid, text, text[], text, text, text, text, uuid[], text[], text, boolean, boolean, text, text[], uuid, integer, integer, boolean)', 'execute')
     and has_function_privilege('service_role', 'public.mc_lt_record_wrap_send(uuid, uuid, text, text[], text, text, text, text, uuid[], text[], text, boolean, boolean, text, text[], uuid, integer, integer, boolean)', 'execute')
     and has_function_privilege('authenticated', 'public.mc_lt_record_mc_score(uuid, timestamptz, boolean)', 'execute')
     and not has_function_privilege('anon', 'public.mc_lt_record_mc_score(uuid, timestamptz, boolean)', 'execute')
     and not has_function_privilege('authenticated', 'public.lead_wrap_submitted_on_convert()', 'execute')
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' I'; end if;

  -- J. converting the lead marks the resident's Wrap packet submitted (resident chosen above had none)
  update lead set converted_resident_id = v_res where id = v_lead;
  if (select wrap_packet_submitted from resident where id = v_res) is true
     and (select wrap_packet_submitted_at from resident where id = v_res) = (select wrap_submitted_at from mc_lt_track where lead_id = v_lead)
     and (select wrap_packet_submitted_by from resident where id = v_res) like 'Sent from lead%'
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' J'; end if;

  raise exception 'PROOF RESULT: % passed, % failed.%', v_pass, v_fail, coalesce(nullif(v_msg, ''), ' none');
end;
$proof$;
