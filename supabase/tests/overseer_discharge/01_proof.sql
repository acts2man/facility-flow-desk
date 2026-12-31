-- Proof for 20270103181700_overseer_discharge_resident.sql on a throwaway cluster. Ends in RAISE EXCEPTION with the report.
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
  st text; r jsonb; n int;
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

  -- anon has no EXECUTE
  begin
    execute 'set local role anon';
    perform public.overseer_discharge_resident(rA, T, 'hospital', 'reason text');
    reset role; bad := bad + 1; log := log || E'\nFAIL anon could call it';
  exception when insufficient_privilege then reset role; ok := ok + 1; log := log || E'\nPASS anon: permission denied';
  end;

  -- refusals (each its own subtransaction)
  for st, procedure_note in select * from (values
      (CG::text||'|'||rA||'|'||T||'|hospital|long reason', 'caregiver refused'),
      (O2::text||'|'||rA||'|'||T||'|hospital|long reason', 'inactive overseer refused'),
      (RSC::text||'|'||rA||'|'||T||'|hospital|long reason', 'RSC refused (office uses the staff page)'),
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
      perform public.overseer_discharge_resident(split_part(st,'|',2)::uuid, split_part(st,'|',3)::date, split_part(st,'|',4), split_part(st,'|',5));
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
  r := public.overseer_discharge_resident(rA, T-1, 'hospital', '  Went to hospital, not returning  ');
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

  -- second try on the same resident is refused
  begin
    perform set_config('request.jwt.claim.sub', O::text, true);
    execute 'set local role authenticated';
    perform public.overseer_discharge_resident(rA, T, 'hospital', 'again again');
    reset role; bad := bad + 1; log := log || E'\nFAIL second discharge ran';
  exception when insufficient_privilege or invalid_parameter_value then reset role; ok := ok + 1; log := log || E'\nPASS second discharge refused';
  end;

  -- a home she covers today
  perform set_config('request.jwt.claim.sub', O::text, true);
  execute 'set local role authenticated';
  r := public.overseer_discharge_resident(rC, T, 'deceased', 'Passed away at home');
  reset role;
  if (select status from resident where id = rC) = 'deceased' then
    ok := ok + 1; log := log || E'\nPASS covered home: discharge works, deceased status';
  else bad := bad + 1; log := log || E'\nFAIL covered home: ' || r::text; end if;

  -- untouched: the other home's resident
  if (select status from resident where id = rB) = 'active' and (select status from bed where id = rB) = 'occupied' then
    ok := ok + 1; log := log || E'\nPASS other home untouched';
  else bad := bad + 1; log := log || E'\nFAIL other home changed'; end if;

  raise exception '%', log || E'\nRESULT: ' || ok || ' PASS, ' || bad || ' FAIL';
end $$;
