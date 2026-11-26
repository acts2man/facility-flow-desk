-- PEOPLE LANE PR 2 proof. Run as ONE batch:  BEGIN; <migration *_rls_people_staff_pay.sql>; <this DO block>; ROLLBACK.
-- The block always ends in RAISE EXCEPTION, so nothing persists even if the ROLLBACK is forgotten. The exception text is the report.
-- Seats: REAL active login where one exists with no additional roles, else SIMULATED inside this rolled-back batch (REAL/SIM is printed).
-- No active caregiver, home_admin, home_director or it_department login exists on 2026-11-26, so those are simulated, plus one
-- home_director holding the "Workforce" tab grant (an editor who is NOT a pay seat).
do $t$
declare
  v_pass int := 0; v_fail int := 0; v_rep text := '';
  seat text; v_uid uuid; v_email text; i int; n bigint; tot bigint; tot_sra bigint; rc bigint; got boolean; exp boolean;
  v_sqlstate text; v_msg text; v_x uuid; v_z uuid; v_fac uuid; v_pay_before numeric; v_pay_after numeric; v_payload jsonb; v_new uuid;
  seats text[] := array['app_manager','executive_director','office_manager','compliance_manager','accounting_manager','placement_agent',
                        'resident_services_coordinator','it_department','home_director','home_admin','caregiver','home_director_workforce'];
  uids jsonb := '{}'; srcs jsonb := '{}';
  pay jsonb := '{"app_manager":true,"executive_director":true,"office_manager":true}';
  edit jsonb := '{"app_manager":true,"executive_director":true,"office_manager":true,"compliance_manager":true,"home_director_workforce":true}';
  sensitive_staff text[] := array['pay_rate','pay_rate_type','pay_frequency','pay_cycle_start_date','pay_one_time_date','payment_method',
    'payout_llc_override','default_payout_type','payout_deposit_holder_staff_id','payout_deposit_account_last4','payout_deposit_note','tax_id_last4'];
  sensitive_sra text[] := array['pay_rate','pay_rate_type','pay_frequency','pay_cycle_start_date','pay_one_time_date'];
  c text; rel text;
begin
  -- seats
  foreach seat in array seats loop
    v_uid := null;
    if seat <> 'home_director_workforce' then
      select up.id into v_uid
        from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
       where up.is_active and normalize_role(fa.assigned_role)=seat
         and (case when jsonb_typeof(fa.additional_roles)='array' then jsonb_array_length(fa.additional_roles) else 0 end) = 0
         and (case when jsonb_typeof(up.tab_access)='array' then jsonb_array_length(up.tab_access) else 0 end) = 0
       order by up.id limit 1;
    end if;
    if v_uid is not null then
      uids := uids || jsonb_build_object(seat, v_uid); srcs := srcs || jsonb_build_object(seat,'REAL');
    else
      v_uid := gen_random_uuid(); v_email := 'zz-proof-'||seat||'@example.invalid';
      insert into auth.users (id, instance_id, aud, role, email) values (v_uid,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',v_email);
      update user_profile set is_active = true where id = v_uid;
      if seat = 'home_director_workforce' then
        -- the account-field guard refuses a tab_access change from a session with no administrator login; bypass it for this one setup row only
        execute 'set local session_replication_role = replica';
        update user_profile set tab_access = '["Workforce"]'::jsonb where id = v_uid;
        execute 'set local session_replication_role = origin';
      end if;
      insert into functional_assignment (user_email, assigned_role)
        values (v_email, case when seat='home_director_workforce' then 'home_director' else seat end);
      uids := uids || jsonb_build_object(seat, v_uid); srcs := srcs || jsonb_build_object(seat,'SIM');
    end if;
  end loop;
  execute 'set local session_replication_role = origin';

  select count(*) into tot from public.staff;
  select count(*) into tot_sra from public.staff_role_assignment;
  select id into v_x from public.staff where pay_rate is not null order by id limit 1;
  select s.id, f.id into v_z, v_fac from public.staff s cross join public.facility f
   where s.id <> v_x and coalesce(s.do_not_rehire,false) = false
     and not exists (select 1 from public.staff_role_assignment r where r.staff_id = s.id and r.facility_id = f.id)
   order by s.id, f.id limit 1;

  -- 1. structure: policies, privileges, view columns (nothing sensitive is exposed; every column is either exposed or listed)
  for rel in select unnest(array['staff','staff_role_assignment']) loop
    if (select count(*) from pg_policies where schemaname='public' and tablename=rel) = 4
       and not exists (select 1 from pg_policies where schemaname='public' and tablename=rel and (qual='true' or with_check='true'))
    then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL policies '||rel||';'; end if;
    if exists (select 1 from unnest(array['TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) pv where has_table_privilege('authenticated','public.'||rel,pv))
       or exists (select 1 from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) pv where has_table_privilege('anon','public.'||rel,pv))
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL privileges '||rel||';'; else v_pass:=v_pass+1; end if;
  end loop;
  foreach rel in array array['staff_directory','staff_editor'] loop
    foreach c in array sensitive_staff loop
      if exists (select 1 from information_schema.columns where table_schema='public' and table_name=rel and column_name=c)
      then v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s exposes %s;',rel,c); else v_pass:=v_pass+1; end if;
    end loop;
  end loop;
  foreach rel in array array['staff_role_assignment_directory','staff_role_assignment_editor'] loop
    foreach c in array sensitive_sra loop
      if exists (select 1 from information_schema.columns where table_schema='public' and table_name=rel and column_name=c)
      then v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s exposes %s;',rel,c); else v_pass:=v_pass+1; end if;
    end loop;
  end loop;
  -- every staff column is either in the directory view or on the sensitive list (a forgotten new column would show here)
  for c in select column_name from information_schema.columns where table_schema='public' and table_name='staff' loop
    if exists (select 1 from information_schema.columns where table_schema='public' and table_name='staff_directory' and column_name=c)
       or c = any(sensitive_staff) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL staff column %s is neither exposed nor sensitive;',c); end if;
  end loop;
  for c in select column_name from information_schema.columns where table_schema='public' and table_name='staff_role_assignment' loop
    if exists (select 1 from information_schema.columns where table_schema='public' and table_name='staff_role_assignment_directory' and column_name=c)
       or c = any(sensitive_sra) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL sra column %s is neither exposed nor sensitive;',c); end if;
  end loop;
  -- the four new views: EXACT privilege sets (default privileges would have given authenticated and anon everything, which for the
  -- directory views meant a signed-in login could UPDATE staff through them)
  foreach rel in array array['staff_directory','staff_role_assignment_directory','staff_editor','staff_role_assignment_editor'] loop
    foreach c in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] loop
      exp := case when rel like '%\_directory' then c = 'SELECT' else c in ('SELECT','INSERT','UPDATE','DELETE') end;
      if has_table_privilege('authenticated','public.'||rel,c) is distinct from exp
      then v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL authenticated %s on %s should be %s;',c,rel,exp); else v_pass:=v_pass+1; end if;
      if has_table_privilege('anon','public.'||rel,c)
      then v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL anon holds %s on %s;',c,rel); else v_pass:=v_pass+1; end if;
    end loop;
    -- PUBLIC (grantee 0) must hold nothing either
    if exists (select 1 from pg_class k, aclexplode(coalesce(k.relacl, acldefault('r', k.relowner))) a where k.oid = ('public.'||rel)::regclass and a.grantee = 0)
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL PUBLIC holds a privilege on '||rel||';'; else v_pass:=v_pass+1; end if;
  end loop;
  foreach rel in array array['staff_editor','staff_role_assignment_editor'] loop
    if (select coalesce('security_barrier=true' = any(reloptions), false) from pg_class where oid = ('public.'||rel)::regclass)
    then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL security_barrier missing on '||rel||';'; end if;
  end loop;
  -- the three functions this PR creates or changes: anon / PUBLIC cannot execute them
  foreach rel in array array['can_view_staff_pay','can_edit_staff_nonpay','block_schedule_for_do_not_rehire'] loop
    if has_function_privilege('anon', ('public.'||rel||'()')::regprocedure, 'EXECUTE')
       or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = ('public.'||rel||'()')::regprocedure and a.grantee = 0)
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL function open to anon/PUBLIC '||rel||';'; else v_pass:=v_pass+1; end if;
  end loop;
  if (select prosecdef from pg_proc where proname='block_schedule_for_do_not_rehire' and pronamespace='public'::regnamespace)
  then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL do-not-rehire guard is not SECURITY DEFINER;'; end if;

  foreach seat in array seats loop
    select count(*) into tot from public.staff;
    select count(*) into tot_sra from public.staff_role_assignment;
    perform set_config('request.jwt.claims', json_build_object('sub',uids->>seat,'role','authenticated')::text, true);
    perform set_config('role','authenticated',true);

    -- 2. gates
    execute 'select public.can_view_staff_pay()' into got;
    if got = coalesce((pay->>seat)::boolean,false) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL pay gate %s=%s;',seat,got); end if;
    execute 'select public.can_edit_staff_nonpay()' into got;
    if got = coalesce((edit->>seat)::boolean,false) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL edit gate %s=%s;',seat,got); end if;

    -- 3. real tables: pay seats see everything, nobody else sees a row
    select count(*) into n from public.staff;
    if (coalesce((pay->>seat)::boolean,false) and n=tot) or (not coalesce((pay->>seat)::boolean,false) and n=0) then v_pass:=v_pass+1;
    else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL staff read %s saw %s of %s;',seat,n,tot); end if;
    select count(*) into n from public.staff_role_assignment;
    if (coalesce((pay->>seat)::boolean,false) and n=tot_sra) or (not coalesce((pay->>seat)::boolean,false) and n=0) then v_pass:=v_pass+1;
    else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL sra read %s saw %s of %s;',seat,n,tot_sra); end if;

    -- 4. directory views: every seat sees every row, with correct yes/no flags and no pay column
    select count(*) into n from public.staff_directory;
    if n = tot then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL staff_directory %s saw %s of %s;',seat,n,tot); end if;
    select count(*) into n from public.staff_role_assignment_directory;
    if n = tot_sra then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL sra_directory %s saw %s of %s;',seat,n,tot_sra); end if;
    select count(*) into n from public.staff_directory where has_pay_rate;
    perform set_config('role','postgres',true);
    select count(*) into tot from public.staff where pay_rate is not null; -- reuse tot only briefly
    if n = tot then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL has_pay_rate flag %s %s vs %s;',seat,n,tot); end if;
    select count(*) into tot from public.staff;
    perform set_config('role','authenticated',true);
    if not coalesce((pay->>seat)::boolean,false) then
      v_sqlstate := 'none';
      begin execute 'select pay_rate from public.staff_directory limit 1'; exception when others then v_sqlstate := sqlstate; end;
      if v_sqlstate='42703' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s could name pay_rate on the directory (%s);',seat,v_sqlstate); end if;
      v_sqlstate := 'none';
      begin execute 'select tax_id_last4 from public.staff_directory limit 1'; exception when others then v_sqlstate := sqlstate; end;
      if v_sqlstate='42703' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s could name tax_id_last4 (%s);',seat,v_sqlstate); end if;
    end if;

    -- 4b. nobody writes through a directory view (the privilege is gone, so this is a permission error, not a quiet zero)
    foreach rel in array array['staff_directory','staff_role_assignment_directory'] loop
      v_sqlstate := 'none';
      begin execute format('update public.%I set id = id', rel); exception when others then v_sqlstate := sqlstate; end;
      if v_sqlstate = '42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s could UPDATE through %s (%s);',seat,rel,v_sqlstate); end if;
      v_sqlstate := 'none';
      begin execute format('delete from public.%I', rel); exception when others then v_sqlstate := sqlstate; end;
      if v_sqlstate = '42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s could DELETE through %s (%s);',seat,rel,v_sqlstate); end if;
    end loop;
    v_sqlstate := 'none';
    begin insert into public.staff_directory (first_name,last_name) values ('Proof','Dir'); exception when others then v_sqlstate := sqlstate; end;
    if v_sqlstate = '42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s could INSERT through staff_directory (%s);',seat,v_sqlstate); end if;
    v_sqlstate := 'none';
    begin truncate public.staff_editor; exception when others then v_sqlstate := sqlstate; end;
    if v_sqlstate in ('42501','42809') then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s could TRUNCATE through staff_editor (%s);',seat,v_sqlstate); end if;

    -- 5. writes on the real tables: pay seats only
    update public.staff set notes = notes where id = v_x; get diagnostics rc = row_count;
    if (coalesce((pay->>seat)::boolean,false) and rc=1) or (not coalesce((pay->>seat)::boolean,false) and rc=0) then v_pass:=v_pass+1;
    else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL base staff update %s rows=%s;',seat,rc); end if;
    v_sqlstate := 'none';
    begin insert into public.staff (first_name,last_name) values ('Proof','Base'); exception when others then v_sqlstate := sqlstate; end;
    if (coalesce((pay->>seat)::boolean,false) and v_sqlstate='none') or (not coalesce((pay->>seat)::boolean,false) and v_sqlstate='42501') then v_pass:=v_pass+1;
    else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL base staff insert %s state=%s;',seat,v_sqlstate); end if;
    delete from public.staff where first_name='Proof' and last_name='Base' and false;

    -- 6. writes through the editor views: editor seats only, and never a pay column
    update public.staff_editor set notes = notes where id = v_x; get diagnostics rc = row_count;
    if (coalesce((edit->>seat)::boolean,false) and rc=1) or (not coalesce((edit->>seat)::boolean,false) and rc=0) then v_pass:=v_pass+1;
    else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL editor update %s rows=%s;',seat,rc); end if;
    v_sqlstate := 'none';
    begin update public.staff_editor set pay_rate = 1 where id = v_x; exception when others then v_sqlstate := sqlstate; end;
    if v_sqlstate='42703' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s could write pay_rate through the editor view (%s);',seat,v_sqlstate); end if;
    v_sqlstate := 'none'; v_new := null;
    begin insert into public.staff_editor (first_name,last_name,role,status) values ('Proof','Editor','caregiver','active') returning id into v_new;
    exception when others then v_sqlstate := sqlstate; end;
    if coalesce((edit->>seat)::boolean,false) then
      if v_sqlstate='none' and v_new is not null then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL editor insert %s state=%s;',seat,v_sqlstate); end if;
    else
      if v_sqlstate in ('44000','42501') then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL non-editor insert %s state=%s;',seat,v_sqlstate); end if;
    end if;
    -- role rows: insert, upsert on the real unique key, delete
    v_sqlstate := 'none'; v_new := null;
    begin
      insert into public.staff_role_assignment_editor (staff_id,facility_id,staff_role,is_primary,status) values (v_z,v_fac,'caregiver',false,'active') returning id into v_new;
      insert into public.staff_role_assignment_editor (staff_id,facility_id,staff_role,is_primary,status) values (v_z,v_fac,'caregiver',false,'inactive')
        on conflict (staff_id,facility_id,staff_role) do update set status = excluded.status;
      delete from public.staff_role_assignment_editor where id = v_new;
      get diagnostics rc = row_count;
    exception when others then v_sqlstate := sqlstate; rc := -1; end;
    if coalesce((edit->>seat)::boolean,false) then
      if v_sqlstate='none' and rc=1 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL editor role-row insert/upsert/delete %s state=%s rc=%s;',seat,v_sqlstate,rc); end if;
    else
      if v_sqlstate in ('44000','42501') then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL non-editor role-row insert %s state=%s;',seat,v_sqlstate); end if;
    end if;

    -- 7. anonymous-style probes are done once below as role anon
    perform set_config('role','postgres',true);
  end loop;

  -- 8. an editor's write never changes a pay column (value compared before and after)
  select pay_rate into v_pay_before from public.staff where id = v_x;
  perform set_config('request.jwt.claims', json_build_object('sub',uids->>'compliance_manager','role','authenticated')::text, true);
  perform set_config('role','authenticated',true);
  update public.staff_editor set notes = coalesce(notes,'') || ' ', first_name = first_name where id = v_x;
  perform set_config('role','postgres',true);
  select pay_rate into v_pay_after from public.staff where id = v_x;
  if v_pay_before is not distinct from v_pay_after and v_pay_before is not null then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL pay_rate changed %s -> %s;',v_pay_before,v_pay_after); end if;

  -- 9. the do-not-rehire scheduling guard still fires for a seat that cannot read the staff table
  update public.staff set do_not_rehire = true where id = v_z;
  select to_jsonb(sa) - 'id' into v_payload from public.schedule_assignment sa limit 1;
  v_payload := jsonb_set(v_payload, '{staff_id}', to_jsonb(v_z::text));
  foreach seat in array array['compliance_manager','home_director_workforce'] loop
    perform set_config('request.jwt.claims', json_build_object('sub',uids->>seat,'role','authenticated')::text, true);
    perform set_config('role','authenticated',true);
    v_sqlstate := 'none'; v_msg := '';
    begin insert into public.schedule_assignment select (jsonb_populate_record(null::public.schedule_assignment, v_payload)).*;
    exception when others then v_sqlstate := sqlstate; v_msg := sqlerrm; end;
    if v_sqlstate='23514' and v_msg like 'DO NOT REHIRE%' then v_pass:=v_pass+1;
    else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL do-not-rehire guard as %s: state=%s msg=%s;',seat,v_sqlstate,left(v_msg,70)); end if;
    perform set_config('role','postgres',true);
  end loop;

  -- 10. signed out
  perform set_config('role','anon',true);
  foreach rel in array array['staff','staff_role_assignment','staff_directory','staff_role_assignment_directory','staff_editor','staff_role_assignment_editor'] loop
    v_sqlstate := 'none';
    begin execute format('select count(*) from public.%I', rel) into n; exception when others then v_sqlstate := sqlstate; end;
    if v_sqlstate='42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL anon read %s state=%s;',rel,v_sqlstate); end if;
  end loop;
  perform set_config('role','postgres',true);

  raise exception 'PEOPLE-STAFF-PAY PROOF: pass=% fail=% | seats=% | %', v_pass, v_fail, srcs::text, case when v_fail=0 then 'ALL PASS' else v_rep end;
end
$t$;
