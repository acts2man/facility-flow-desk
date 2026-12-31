-- Proof for 20270103181700 (one discharge door for office and overseers, billing log) and 20270103182600 (discharge FYIs) on a throwaway cluster. Ends in RAISE EXCEPTION with the report.
do $$
declare
  ok int := 0; bad int := 0; log text := '';
  T date := (now() at time zone 'America/Los_Angeles')::date;
  O uuid := '00000000-0000-0000-0000-0000000000a1'; CG uuid := '00000000-0000-0000-0000-0000000000a2';
  O2 uuid := '00000000-0000-0000-0000-0000000000a3'; RSC uuid := '00000000-0000-0000-0000-0000000000a4';
  FA uuid := '00000000-0000-0000-0000-0000000000f1'; FB uuid := '00000000-0000-0000-0000-0000000000f2'; FC uuid := '00000000-0000-0000-0000-0000000000f3';
  rA uuid := '00000000-0000-0000-0000-0000000000b1'; rB uuid := '00000000-0000-0000-0000-0000000000b2';
  rC uuid := '00000000-0000-0000-0000-0000000000b3'; rD uuid := '00000000-0000-0000-0000-0000000000b4';
  pay_prog uuid := '00000000-0000-0000-0000-0000000000c1'; pay_pp uuid := '00000000-0000-0000-0000-0000000000c2';
  PA1 uuid := '00000000-0000-0000-0000-0000000000a5'; PA2 uuid := '00000000-0000-0000-0000-0000000000a6';
  BK uuid := '00000000-0000-0000-0000-0000000000a7';
  rE uuid := '00000000-0000-0000-0000-0000000000b5'; rF uuid := '00000000-0000-0000-0000-0000000000b6';
  dGood uuid := '00000000-0000-0000-0000-0000000000d1'; dOld uuid := '00000000-0000-0000-0000-0000000000d2';
  dOther uuid := '00000000-0000-0000-0000-0000000000d3'; dWrong uuid := '00000000-0000-0000-0000-0000000000d4';
  EX1 uuid := '00000000-0000-0000-0000-0000000000e1'; EX2 uuid := '00000000-0000-0000-0000-0000000000e2';
  rG uuid := '00000000-0000-0000-0000-0000000000b7'; rH uuid := '00000000-0000-0000-0000-0000000000b8';
  st text; r jsonb; n int; d text;
  procedure_note text;
begin
  if (select md5(prosrc) from pg_proc where oid = 'public.discharge_resident(uuid,date,text,date,text)'::regprocedure)
     <> '113b28d1cc0dea28eb793d48f6f15f91' then
    raise exception 'FAIL discharge_resident body differs from live'; end if;
  ok := ok + 1; log := log || E'\nPASS discharge_resident body = live (md5 113b28d1…)';

  insert into user_profile values (O,'o@x',true),(CG,'cg@x',true),(O2,'o2@x',false),(RSC,'rsc@x',true);
  insert into functional_assignment values ('o@x','home_overseer','[]'),('cg@x','caregiver','[]'),('o2@x','home_overseer','[]'),('rsc@x','resident_services_coordinator','[]');
  insert into facility values (FA,'#1 A','LLC-1'),(FB,'#2 B','LLC-1'),(FC,'#3 C','LLC-1');
  insert into room values (FA,FA),(FB,FB),(FC,FC);
  insert into bed values (rA,FA,'occupied'),(rB,FB,'occupied'),(rC,FC,'occupied'),(rD,FA,'vacant');
  insert into user_facility_access values (O,'o@x',FA),(O2,'o2@x',FA);
  insert into overseer_cover values (O,FC,T-1,T+1);
  insert into resident(id,first_name,last_name,status) values (rA,'A','A','active'),(rB,'B','B','active'),(rC,'C','C','active'),(rD,'D','D','discharged');
  insert into assignment(resident_id,bed_id,status,start_date) values (rA,rA,'active',T-60),(rB,rB,'active',T-60),(rC,rC,'active',T-10),(rD,rD,'completed',T-90);
  insert into payer_alias values (pay_prog,false,'usage_based',false),(pay_pp,false,'calendar_based',true);
  insert into billing_profile values (gen_random_uuid(),rA,pay_prog,'MasterCare',  'active',3000,T-60,true,null),
                                     (gen_random_uuid(),rA,pay_pp,  'Private Pay','active',1200,T-60,true,null),
                                     (gen_random_uuid(),rC,pay_prog,'MasterCare',  'active',3000,T-10,true,null);
  insert into resident_hold_event(resident_id,status,hold_start) values (rA,'active',now()-interval '2 days');
  insert into system_alert(resident_id) values (rA);
  update facility set home_number = right(name, length(name) - 1) where true;
  update facility set home_number = split_part(home_number, ' ', 1);
  insert into user_profile values (PA1,'pa1@x',true),(PA2,'pa2@x',false),(BK,'bk@x',true);
  insert into functional_assignment values ('pa1@x','placement_agent','[]'),('pa2@x','placement_agent','[]'),
    ('bk@x','compliance_manager','["resident_services_coordinator","placement_agent"]');
  insert into bed values (rE,FA,'occupied'),(rF,FA,'occupied');
  insert into resident(id,first_name,last_name,status) values (rE,'E','E','active'),(rF,'F','F','active');
  insert into assignment(resident_id,bed_id,status,start_date) values (rE,rE,'active',T-30),(rF,rF,'active',T-30);
  insert into resident_document(id,resident_id,document_type,file_url,created_at) values
    (dGood,rE,'move_out_form','https://x/good.pdf',now()),
    (dOld,rE,'move_out_form','https://x/old.pdf',now()-interval '40 days'),
    (dOther,rB,'move_out_form','https://x/other.pdf',now()),
    (dWrong,rE,'discharge_paperwork','https://x/wrong.pdf',now());
  update user_profile set first_name = 'Olive', last_name = 'Overseer' where id = O;
  insert into user_profile(id,email,is_active,first_name,last_name) values (EX1,'ex1@x',true,'Exec','One'),(EX2,'ex2@x',true,'Owner','Login');
  insert into functional_assignment values ('ex1@x','executive_director','[]'),('ex2@x','app_manager','[]');
  insert into bed values (rG,FB,'occupied'),(rH,FB,'occupied');
  insert into resident(id,first_name,last_name,status) values (rG,'G','G','active'),(rH,'H','H','active');
  insert into assignment(resident_id,bed_id,status,start_date) values (rG,rG,'active',T-60),(rH,rH,'active',T-60);
  insert into billing_profile values (gen_random_uuid(),rG,pay_prog,'MasterCare','active',3000,T-60,true,null);

  -- anon has no EXECUTE
  begin
    execute 'set local role anon';
    perform public.discharge_resident_with_rules(rA, T, 'hospital', 'reason text');
    reset role; bad := bad + 1; log := log || E'\nFAIL anon could call it';
  exception when insufficient_privilege then reset role; ok := ok + 1; log := log || E'\nPASS anon: permission denied';
  end;

  -- refusals (each its own subtransaction)
  for st, procedure_note in select * from (values
      (CG::text||'|'||rA||'|'||T||'|hospital|long reason', 'caregiver refused'),
      (O2::text||'|'||rA||'|'||T||'|hospital|long reason', 'inactive overseer refused'),
      (PA1::text||'|'||rA||'|'||T||'|hospital|long reason', 'placement agent refused'),
      (O::text||'|'||rB||'|'||T||'|hospital|long reason', 'overseer, resident in another home refused'),
      (O::text||'|'||rD||'|'||T||'|hospital|long reason', 'overseer, already discharged resident refused'),
      (O::text||'|'||rA||'|'||(T+1)||'|hospital|long reason', 'future date refused'),
      (O::text||'|'||rA||'|'||(T-32)||'|hospital|long reason', '32 days back refused'),
      (O::text||'|'||rA||'|'||T||'|vacation|long reason', 'unknown type refused'),
      (O::text||'|'||rA||'|'||T||'|hospital|ab', 'short reason refused'),
      (O::text||'|'||rC||'|'||(T-11)||'|hospital|long reason', 'date before placement start refused')
    ) v(a,b) loop
    begin
      perform set_config('request.jwt.claim.sub', split_part(st,'|',1), true);
      execute 'set local role authenticated';
      perform public.discharge_resident_with_rules(split_part(st,'|',2)::uuid, split_part(st,'|',3)::date, split_part(st,'|',4), split_part(st,'|',5));
      reset role; bad := bad + 1; log := log || E'\nFAIL ' || procedure_note || ' (it ran)';
    exception when insufficient_privilege or invalid_parameter_value then
      reset role; ok := ok + 1; log := log || E'\nPASS ' || procedure_note || ' — ' || sqlerrm;
    end;
  end loop;

  -- direct call of discharge_resident by the overseer is still refused or writes nothing (row security unchanged)
  begin
    perform set_config('request.jwt.claim.sub', O::text, true);
    execute 'set local role authenticated';
    r := public.discharge_resident(rA, T, 'hospital', T, 'direct');
    reset role;
    raise exception 'ran';
  exception when others then
    reset role;
    if sqlerrm <> 'ran' or ((select status from resident where id = rA) = 'active'
       and (select count(*) from billing_profile where resident_id = rA and status = 'active') = 2) then
      ok := ok + 1; log := log || E'\nPASS direct discharge_resident by overseer refused/no-op (' || sqlerrm || ')';
    else bad := bad + 1; log := log || E'\nFAIL direct discharge_resident by overseer wrote rows'; end if;
  end;
  delete from final_invoice_calls;

  -- the real thing: her own home, valid form
  perform set_config('request.jwt.claim.sub', O::text, true);
  execute 'set local role authenticated';
  r := public.discharge_resident_with_rules(rA, T-1, 'hospital', '  Went to hospital, not returning  ');
  reset role;
  if (r->>'success')::boolean and (select status from resident where id = rA) = 'discharged'
     and (select discharge_date from resident where id = rA) = T-1
     and (select discharge_reason from resident where id = rA) = 'Went to hospital, not returning'
     and (select count(*) from assignment where resident_id = rA and status = 'completed' and end_date = T-1) = 1
     and (select status from bed where id = rA) = 'vacant'
     and (select count(*) from billing_profile where resident_id = rA and status = 'inactive' and not billing_active and end_date = T-1) = 2
     and (select count(*) from resident_hold_event where resident_id = rA and status = 'closed') = 1
     and (select count(*) from system_alert where resident_id = rA and resolved_by = 'auto_discharge') = 1
     and (select count(*) from review_tasks where resident_id = rA) = 1 then
    ok := ok + 1; log := log || E'\nPASS overseer discharge: status, date, reason, assignment, bed, both profiles off, hold closed, alert resolved, accounting review task';
  else bad := bad + 1; log := log || E'\nFAIL overseer discharge result: ' || r::text; end if;
  -- final invoice only for the program payer, through the discharge day; private pay skipped
  select count(*) into n from final_invoice_calls;
  if n >= 1 and (select max(pe) from final_invoice_calls) = T-1
     and not exists (select 1 from final_invoice_calls f join billing_profile b on b.id = f.profile_id where b.payer_alias_id = pay_pp)
     and r->'skipped' @> jsonb_build_array(jsonb_build_object('payer','Private Pay')) is not null
     and (r->'skipped')::text like '%prepaid%' then
    ok := ok + 1; log := log || E'\nPASS final invoice for the program payer through the discharge day; private pay skipped (billed in advance)';
  else bad := bad + 1; log := log || E'\nFAIL final invoice calls: ' || n || ' ' || r::text; end if;

  -- billing log written by the database for the overseer's discharge
  if (select count(*) from billing_audit_log where resident_id = rA::text and entity_type = 'Resident' and action = 'discharged'
        and performed_by = 'Olive Overseer' and performed_by_id = O and performed_by_email = 'o@x'
        and notes like 'Resident discharged ' || to_char(T-1,'YYYY-MM-DD') || ' — type: hospital — reason: Went to hospital, not returning — status active → discharged — 2 billing profile(s) deactivated — ' || (select count(*) from jsonb_array_elements(r->'invoices') e where (e->'result'->>'created')::boolean) || ' final invoice(s) generated — not billed — Private Pay:%'
        and (field_changes::jsonb)->>'via' = 'overseer') = 1
     and (select count(*) from billing_audit_log where resident_id = rA::text and entity_type = 'BillingProfile' and action = 'edited'
        and notes like 'Billing profile deactivated by discharge — payer: %') = 2
     and (select count(*) from billing_audit_log l join accounting_invoice ai on ai.id::text = l.entity_id and ai.resident_id = rA and ai.llc_id = 'LLC-T'
           where l.resident_id = rA::text and l.entity_type = 'Invoice' and l.action = 'created'
             and l.notes like 'Final discharge invoice T-INV-% created for MasterCare — $1,234.50 for service period %')
         = (select count(*) from jsonb_array_elements(r->'invoices') e where (e->'result'->>'created')::boolean)
     and (select count(*) from final_invoice_calls) >= 1
     and (select count(*) from billing_audit_log where resident_id = rA::text)
         = 3 + (select count(*) from jsonb_array_elements(r->'invoices') e where (e->'result'->>'created')::boolean) then
    ok := ok + 1; log := log || E'\nPASS billing log: 1 resident row, 2 profile rows, one row per final invoice, attributed to the overseer';
  else bad := bad + 1; log := log || E'\nFAIL billing log rows: ' || coalesce((select string_agg(entity_type||':'||notes, ' | ') from billing_audit_log where resident_id = rA::text), '(none)'); end if;

  -- second try on the same resident is refused
  begin
    perform set_config('request.jwt.claim.sub', O::text, true);
    execute 'set local role authenticated';
    perform public.discharge_resident_with_rules(rA, T, 'hospital', 'again again');
    reset role; bad := bad + 1; log := log || E'\nFAIL second discharge ran';
  exception when insufficient_privilege or invalid_parameter_value then reset role; ok := ok + 1; log := log || E'\nPASS second discharge refused';
  end;


  -- FYI notices after the overseer discharge of rA (home #1: beds rA and rD now open, home #2 and #3 full)
  if (select count(*) from system_alert where alert_type = 'resident_discharged_fyi' and source_entity_id = rA
        and alert_domain = 'compliance' and assigned_to_user_id = RSC::text) = 1
     and (select count(*) from system_alert where alert_type = 'resident_discharged_fyi' and source_entity_id = rA
        and alert_domain = 'placement' and assigned_to_user_id = PA1::text) = 1
     and (select count(*) from system_alert where alert_type = 'resident_discharged_fyi' and source_entity_id = rA) = 2 then
    ok := ok + 1; log := log || E'\nPASS FYI: one to the active RSC, one to the active placement agent; none to the inactive agent or the backup';
  else bad := bad + 1; log := log || E'\nFAIL FYI recipients: ' || (select string_agg(alert_domain||':'||assigned_to_user_id, ', ') from system_alert where alert_type = 'resident_discharged_fyi'); end if;
  if not exists (select 1 from system_alert where alert_type = 'resident_discharged_fyi' and (resident_id is not null or resolved_at is not null or promotable))
     and (select count(*) from system_alert where alert_type = 'resident_discharged_fyi' and source_entity_id = rA and description !~ '\$') = 2 then
    ok := ok + 1; log := log || E'\nPASS FYI alerts stay open (no resident_id, so discharge does not auto-resolve them), not promotable, no dollar sign';
  else bad := bad + 1; log := log || E'\nFAIL FYI alert shape'; end if;
  select description into d from system_alert where alert_type = 'resident_discharged_fyi' and source_entity_id = rA and alert_domain = 'placement';
  if d like '%Open beds now: 2 at #1 A, 2 across all homes.%' and d like 'A A was discharged from #1 A on %Reason: Hospital.%' then
    ok := ok + 1; log := log || E'\nPASS placement FYI text: ' || d;
  else bad := bad + 1; log := log || E'\nFAIL placement FYI text: ' || coalesce(d,'(none)'); end if;
  select description into d from system_alert where alert_type = 'resident_discharged_fyi' and source_entity_id = rA and alert_domain = 'compliance';
  if d not like '%Open beds%' then ok := ok + 1; log := log || E'\nPASS RSC FYI text has no vacancy line: ' || d;
  else bad := bad + 1; log := log || E'\nFAIL RSC FYI text: ' || d; end if;
  -- re-fire with the same discharge date writes nothing new
  update resident set status = 'active' where id = rA; update resident set status = 'discharged' where id = rA;
  if (select count(*) from system_alert where alert_type = 'resident_discharged_fyi' and source_entity_id = rA) = 2 then
    ok := ok + 1; log := log || E'\nPASS FYI re-fire for the same discharge writes nothing new';
  else bad := bad + 1; log := log || E'\nFAIL FYI duplicated on re-fire'; end if;

  -- self-discharge needs this resident's signed move-out form from this stay
  for st, procedure_note in select * from (values
      ('', 'self-discharge with no form refused'),
      (dOther::text, 'self-discharge with another resident''s form refused'),
      (dWrong::text, 'self-discharge with a non-move-out document refused'),
      (dOld::text, 'self-discharge with a form from an earlier stay refused')
    ) v(a,b) loop
    begin
      perform set_config('request.jwt.claim.sub', O::text, true);
      execute 'set local role authenticated';
      perform public.discharge_resident_with_rules(rE, T, 'self_discharge', 'Signed out today', nullif(st,'')::uuid);
      reset role; bad := bad + 1; log := log || E'\nFAIL ' || procedure_note || ' (it ran)';
    exception when insufficient_privilege or invalid_parameter_value then
      reset role; ok := ok + 1; log := log || E'\nPASS ' || procedure_note || ' - ' || sqlerrm;
    end;
  end loop;
  perform set_config('request.jwt.claim.sub', O::text, true);
  execute 'set local role authenticated';
  r := public.discharge_resident_with_rules(rE, T, 'self_discharge', 'Signed out today', dGood);
  reset role;
  if (select status||'/'||discharge_type from resident where id = rE) = 'discharged/self_discharge'
     and (r->>'move_out_document_id')::uuid = dGood and not (r->>'left_without_signing')::boolean then
    ok := ok + 1; log := log || E'\nPASS self-discharge with the signed form: discharged, type self_discharge, form recorded';
  else bad := bad + 1; log := log || E'\nFAIL self-discharge: ' || r::text; end if;

  -- left without signing: needs a 20-character note, saved as self_discharge with the prefix, no office alert
  begin
    perform set_config('request.jwt.claim.sub', O::text, true);
    execute 'set local role authenticated';
    perform public.discharge_resident_with_rules(rF, T, 'left_without_signing', 'He just left');
    reset role; bad := bad + 1; log := log || E'\nFAIL left without signing with a short note ran';
  exception when invalid_parameter_value then reset role; ok := ok + 1; log := log || E'\nPASS left without signing with a short note refused - ' || sqlerrm;
  end;
  perform set_config('request.jwt.claim.sub', O::text, true);
  execute 'set local role authenticated';
  r := public.discharge_resident_with_rules(rF, T, 'left_without_signing', 'Packed his things and left with his son at noon');
  reset role;
  if (select discharge_type from resident where id = rF) = 'self_discharge'
     and (select discharge_reason from resident where id = rF) = 'Left without signing the move-out form. Packed his things and left with his son at noon'
     and (r->>'left_without_signing')::boolean and r->>'move_out_document_id' is null
     and (select count(*) from system_alert where source_entity_id = rF and alert_type <> 'resident_discharged_fyi') = 0 then
    ok := ok + 1; log := log || E'\nPASS left without signing: saved as self_discharge with the note prefix, no office alert';
  else bad := bad + 1; log := log || E'\nFAIL left without signing: ' || r::text; end if;

  -- the office uses the same door and the same rules, without the 31-day and own-home limits
  for st, procedure_note in select * from (values
      (RSC::text||'|'||rH||'|'||T||'|hospital|ab|', 'office: short note refused'),
      (RSC::text||'|'||rH||'|'||T||'|self_discharge|Signed out today|', 'office: self-discharge with no form refused'),
      (RSC::text||'|'||rH||'|'||T||'|vacation|long reason|', 'office: reason outside the list refused'),
      (RSC::text||'|'||rH||'|'||(T-61)||'|hospital|long reason|', 'office: date before placement start refused'),
      (RSC::text||'|'||rH||'|'||(T+1)||'|hospital|long reason|', 'office: future date refused')
    ) v(a,b) loop
    begin
      perform set_config('request.jwt.claim.sub', split_part(st,'|',1), true);
      execute 'set local role authenticated';
      perform public.discharge_resident_with_rules(split_part(st,'|',2)::uuid, split_part(st,'|',3)::date, split_part(st,'|',4), split_part(st,'|',5));
      reset role; bad := bad + 1; log := log || E'\nFAIL ' || procedure_note || ' (it ran)';
    exception when insufficient_privilege or invalid_parameter_value then
      reset role; ok := ok + 1; log := log || E'\nPASS ' || procedure_note || ' - ' || sqlerrm;
    end;
  end loop;
  perform set_config('request.jwt.claim.sub', EX2::text, true);
  execute 'set local role authenticated';
  r := public.discharge_resident_with_rules(rG, T-40, 'family', 'Moved in with her daughter');
  reset role;
  if (r->>'success')::boolean and (select status||'/'||discharge_type||'/'||discharge_date from resident where id = rG) = 'discharged/family/'||(T-40)
     and (select count(*) from billing_profile where resident_id = rG and status = 'inactive') = 1
     and (select count(*) from billing_audit_log where resident_id = rG::text and entity_type = 'Resident'
           and performed_by = 'Exec One' and performed_by_id = EX1 and (field_changes::jsonb)->>'via' = 'office') = 1
     and (select count(*) from billing_audit_log where resident_id = rG::text)
         = 2 + (select count(*) from jsonb_array_elements(r->'invoices') e where (e->'result'->>'created')::boolean) then
    ok := ok + 1; log := log || E'\nPASS office discharge in another home, 40 days back: done, billing log attributed to the mapped seat';
  else bad := bad + 1; log := log || E'\nFAIL office discharge: ' || r::text; end if;
  perform set_config('request.jwt.claim.sub', RSC::text, true);
  execute 'set local role authenticated';
  r := public.discharge_resident_with_rules(rH, T, 'left_without_signing', 'Left with a friend after lunch, would not sign');
  reset role;
  if (select discharge_type from resident where id = rH) = 'self_discharge'
     and (select discharge_reason from resident where id = rH) like 'Left without signing the move-out form. %' then
    ok := ok + 1; log := log || E'\nPASS office: left without signing saved the same way';
  else bad := bad + 1; log := log || E'\nFAIL office left without signing: ' || r::text; end if;

  -- no active primary RSC: the FYI goes to the backup holder instead
  update user_profile set is_active = false where id = RSC;
  -- a home she covers today
  perform set_config('request.jwt.claim.sub', O::text, true);
  execute 'set local role authenticated';
  r := public.discharge_resident_with_rules(rC, T, 'deceased', 'Passed away at home');
  reset role;
  if (select status from resident where id = rC) = 'deceased' then
    ok := ok + 1; log := log || E'\nPASS covered home: discharge works, deceased status';
  else bad := bad + 1; log := log || E'\nFAIL covered home: ' || r::text; end if;

  if (select string_agg(alert_domain||':'||assigned_to_user_id, ',' order by alert_domain) from system_alert
       where alert_type = 'resident_discharged_fyi' and source_entity_id = rC) = 'compliance:'||BK||',placement:'||PA1
     and (select title from system_alert where alert_type = 'resident_discharged_fyi' and source_entity_id = rC and alert_domain = 'compliance') = 'FYI: C C passed away' then
    ok := ok + 1; log := log || E'\nPASS no active primary RSC: FYI went to the backup holder; placement still to its primary; deceased wording';
  else bad := bad + 1; log := log || E'\nFAIL backup fallback: ' || (select string_agg(alert_domain||':'||assigned_to_user_id||':'||title, ', ') from system_alert where alert_type = 'resident_discharged_fyi' and source_entity_id = rC); end if;

  -- untouched: the other home's resident
  if (select status from resident where id = rB) = 'active' and (select status from bed where id = rB) = 'occupied' then
    ok := ok + 1; log := log || E'\nPASS other home untouched';
  else bad := bad + 1; log := log || E'\nFAIL other home changed'; end if;

  -- the old door is closed: a signed-in login cannot run discharge_resident() itself
  if not has_function_privilege('authenticated', 'public.discharge_resident(uuid,date,text,date,text)', 'execute')
     and not has_function_privilege('anon', 'public.discharge_resident(uuid,date,text,date,text)', 'execute')
     and has_function_privilege('service_role', 'public.discharge_resident(uuid,date,text,date,text)', 'execute') then
    ok := ok + 1; log := log || E'\nPASS discharge_resident() not callable by signed-in or signed-out logins, service role keeps it';
  else bad := bad + 1; log := log || E'\nFAIL discharge_resident() grants'; end if;

  raise exception '%', log || E'\nRESULT: ' || ok || ' PASS, ' || bad || ' FAIL';
end $$;
