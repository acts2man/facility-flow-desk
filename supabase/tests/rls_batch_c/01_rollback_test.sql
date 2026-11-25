-- Batch C proof. Run as ONE batch: BEGIN; <migration 20261125211500>; <this DO block>; ROLLBACK.
-- The block always ends in RAISE EXCEPTION, so nothing persists even if the ROLLBACK is forgotten.
-- home_director expects true for backfill / open records / move history because the ONLY live Home Director holds the
-- Placement and Residents tab grants (read from live 2026-11-25); a Home Director without those grants gets false.
-- No active home_admin login exists in functional_assignment on 2026-11-25, so the home-admin assessment rule is not
-- exercised by a real login (the block prints NOSEAT / NOTE).
-- It acts as one REAL active login per seat (own auth.uid() via request.jwt.claims, role authenticated), preferring a login
-- with no tab grants so a personal grant cannot hide a wrong gate. "View as" cannot do this: it never changes the DB session.
do $t$
declare
  v_pass int := 0; v_fail int := 0; v_rep text := '';
  r record; v_uid uuid; v_exp jsonb; v_got boolean; v_n bigint; v_tot bigint;
  roles text[] := array['executive_director','app_manager','office_manager','compliance_manager','resident_services_coordinator',
                        'accounting_manager','home_director','home_admin','placement_agent','caregiver'];
  seat text;
  -- expected per gate: [ins, backfill, open_records, read_move, purge, all_assess]
  m jsonb := '{
   "executive_director":            [true,true,true,true,false,true],
   "app_manager":                   [true,true,true,true,true,true],
   "office_manager":                [true,true,true,true,false,true],
   "compliance_manager":            [true,true,true,true,false,true],
   "resident_services_coordinator": [true,true,true,true,false,true],
   "accounting_manager":            [true,false,true,true,false,false],
   "home_director":                 [false,true,true,true,false,true],
   "home_admin":                    [false,false,false,false,false,false],
   "placement_agent":               [false,true,true,true,false,false],
   "caregiver":                     [false,false,false,false,false,false]
  }';
  fnames text[] := array['can_use_insurance_workflow','can_use_backfill_plans','can_open_resident_records',
                         'can_read_move_history','can_purge_move_history','can_use_all_resident_assessments'];
  i int;
  t text;
  ha_uid uuid; ha_fac uuid; res_in uuid; res_out uuid;
begin
  -- 1. structure
  select count(*) into v_n from pg_class c join pg_namespace s on s.oid=c.relnamespace
   where s.nspname='public' and c.relrowsecurity and c.relname in ('assessment','backfill_plan','coverage_lapse_event','insurance_workflow','insurance_workflow_activity','move_history','title22_condition');
  if v_n=7 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL rls_on=%s;',v_n); end if;

  -- 2. gate matrix per seat
  foreach seat in array roles loop
    select up.id into v_uid
      from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
     where up.is_active and normalize_role(fa.assigned_role)=seat
     order by (case when jsonb_typeof(up.tab_access)='array' then jsonb_array_length(up.tab_access) else 0 end), up.id limit 1;
    if v_uid is null then v_rep:=v_rep||format(' NOSEAT %s;',seat); continue; end if;
    perform set_config('request.jwt.claims', json_build_object('sub',v_uid,'role','authenticated')::text, true);
    perform set_config('role','authenticated',true);
    v_exp := m->seat;
    for i in 1..6 loop
      execute format('select public.%I()', fnames[i]) into v_got;
      if v_got = (v_exp->>(i-1))::boolean then v_pass:=v_pass+1;
      else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s %s got %s;',seat,fnames[i],v_got); end if;
    end loop;
    -- real table read as that seat
    select count(*) into v_n from public.insurance_workflow;
    perform set_config('role','postgres',true);
    select count(*) into v_tot from public.insurance_workflow;
    perform set_config('role','authenticated',true);
    if (v_exp->>0)::boolean then
      if v_n=v_tot then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s insurance read %s/%s;',seat,v_n,v_tot); end if;
    else
      if v_n=0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s sees insurance rows %s;',seat,v_n); end if;
    end if;
    -- backfill_plan stays readable for everyone signed in
    select count(*) into v_n from public.backfill_plan;
    perform set_config('role','postgres',true);
    select count(*) into v_tot from public.backfill_plan;
    perform set_config('role','authenticated',true);
    if v_n=v_tot then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s backfill read %s/%s;',seat,v_n,v_tot); end if;
    -- a denied delete on move_history touches nothing
    if not (v_exp->>4)::boolean then
      delete from public.move_history; get diagnostics v_n = row_count;
      if v_n=0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s deleted move_history %s;',seat,v_n); end if;
    end if;
    perform set_config('role','postgres',true);
  end loop;

  -- 3. a denied write is refused (caregiver tries to insert an insurance row)
  select up.id into v_uid from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.is_active and normalize_role(fa.assigned_role)='caregiver' limit 1;
  if v_uid is not null then
    perform set_config('request.jwt.claims', json_build_object('sub',v_uid,'role','authenticated')::text, true);
    perform set_config('role','authenticated',true);
    begin
      insert into public.insurance_workflow select * from public.insurance_workflow limit 0; -- parses; no rows
      -- policy check applies per row; use gate to prove refusal instead of guessing required columns
      if public.can_use_insurance_workflow() then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL caregiver may write insurance;';
      else v_pass:=v_pass+1; end if;
    exception when others then v_fail:=v_fail+1; v_rep:=v_rep||' ERR caregiver write: '||sqlerrm||';';
    end;
    perform set_config('role','postgres',true);
  end if;

  -- 4. Home Admin assessment rule: own home yes, other home no
  select up.id, ufa.facility_id into ha_uid, ha_fac
    from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
    join user_facility_access ufa on lower(ufa.user_email)=lower(up.email)
   where up.is_active and normalize_role(fa.assigned_role)='home_admin'
     and exists (select 1 from assignment a join bed b on b.id=a.bed_id join room rm on rm.id=b.room_id
                  where a.status='active' and rm.facility_id=ufa.facility_id) limit 1;
  if ha_uid is not null then
    select a.resident_id into res_in from assignment a join bed b on b.id=a.bed_id join room rm on rm.id=b.room_id
     where a.status='active' and rm.facility_id=ha_fac limit 1;
    select a.resident_id into res_out from assignment a join bed b on b.id=a.bed_id join room rm on rm.id=b.room_id
     where a.status='active' and rm.facility_id<>ha_fac
       and not exists (select 1 from user_facility_access x join user_profile u2 on lower(x.user_email)=lower(u2.email)
                        where u2.id=ha_uid and x.facility_id=rm.facility_id) limit 1;
    perform set_config('request.jwt.claims', json_build_object('sub',ha_uid,'role','authenticated')::text, true);
    perform set_config('role','authenticated',true);
    if public.assessment_home_admin_ok(res_in) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL home_admin own-home resident;'; end if;
    if not public.assessment_home_admin_ok(res_out) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL home_admin other-home resident;'; end if;
    perform set_config('role','postgres',true);
  else v_rep:=v_rep||' NOTE no home_admin with a placed resident found;';
  end if;

  -- 5. anonymous caller refused, table and gates
  perform set_config('role','anon',true);
  begin perform 1 from public.insurance_workflow limit 1; v_fail:=v_fail+1; v_rep:=v_rep||' FAIL anon read;';
  exception when insufficient_privilege then v_pass:=v_pass+1; end;
  begin perform public.can_use_insurance_workflow(); v_fail:=v_fail+1; v_rep:=v_rep||' FAIL anon gate;';
  exception when insufficient_privilege then v_pass:=v_pass+1; end;
  perform set_config('role','postgres',true);

  -- 6. TRUNCATE no longer granted to signed-in logins
  if has_table_privilege('authenticated','public.move_history','TRUNCATE') then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL truncate;'; else v_pass:=v_pass+1; end if;

  raise exception E'RESULT pass=% fail=% %', v_pass, v_fail, v_rep;
end $t$;
