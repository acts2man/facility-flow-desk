-- PEOPLE LANE BATCH 1 proof. Run as ONE batch:  BEGIN; <migration *_rls_people_batch1_resident_profile_tables.sql>; <this DO block>; ROLLBACK.
-- (The original checks report as pass=/fail=; the finding-A checks on the three compliance-alert functions report separately as FINDING-A GROUP.)
-- Always ends in RAISE EXCEPTION, so nothing persists. REAL = an active login with no additional roles / tab grants; SIM = created inside
-- this rolled-back batch (printed per run). No active caregiver, home_admin, home_director or it_department login exists on 2026-11-26.
do $t$
declare
  v_pass int := 0; v_fail int := 0; v_rep text := '';
  seat text; v_uid uuid; v_email text; i int; t text; n bigint; tot bigint; rc bigint; got boolean; exp boolean;
  v_payload jsonb; v_sqlstate text;
  -- FINDING A group (kept apart from the original checks so the original count stays comparable)
  v_pass_b int := 0; v_fail_b int := 0; v_rep_b text := ''; v_lic0 bigint; v_lic_b bigint; v_lic_a bigint; v_noprof uuid; v_info text := '';
  fns text[] := array['sync_compliance_system_alerts','generate_compliance_alerts','refresh_compliance_alerts'];
  fn text; fid oid;
  seats text[] := array['executive_director','app_manager','office_manager','compliance_manager','accounting_manager','placement_agent',
                        'resident_services_coordinator','it_department','home_director','home_admin','caregiver','care_home_staff','home_director_residents_tab'];
  uids jsonb := '{}'; srcs jsonb := '{}';
  allowed jsonb := '{"executive_director":true,"app_manager":true,"office_manager":true,"compliance_manager":true,"accounting_manager":true,
                     "placement_agent":true,"resident_services_coordinator":true,"home_director_residents_tab":true}';
  -- table, writes: 'r' read only, 'ru' read+update, 'riu' read+insert+update
  tabs text[][] := array[['resident_stay','r'],['resident_income_pathway','r'],['resident_income_step','ru'],
                         ['lic602_record','riu'],['lic603_record','riu'],['lic625_record','riu']];
begin
  foreach seat in array seats loop
    v_uid := null;
    if seat not in ('home_director_residents_tab','care_home_staff') then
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
      if seat = 'home_director_residents_tab' then
        execute 'set local session_replication_role = replica';
        update user_profile set tab_access = '["Residents"]'::jsonb where id = v_uid;
        execute 'set local session_replication_role = origin';
      end if;
      insert into functional_assignment (user_email, assigned_role)
        values (v_email, case when seat='home_director_residents_tab' then 'home_director' else seat end);
      uids := uids || jsonb_build_object(seat, v_uid); srcs := srcs || jsonb_build_object(seat,'SIM');
    end if;
  end loop;

  -- structure
  for i in 1..array_length(tabs,1) loop
    t := tabs[i][1];
    if (select relrowsecurity from pg_class where oid=('public.'||t)::regclass) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL rls off '||t||';'; end if;
    if exists (select 1 from pg_policies where schemaname='public' and tablename=t and (qual='true' or with_check='true'))
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL open policy left '||t||';'; else v_pass:=v_pass+1; end if;
    if exists (select 1 from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) pv where has_table_privilege('anon','public.'||t,pv))
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL anon privilege '||t||';'; else v_pass:=v_pass+1; end if;
    if has_table_privilege('authenticated','public.'||t,'DELETE') then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL delete grant '||t||';'; else v_pass:=v_pass+1; end if;
    if (tabs[i][2] = 'r') = (has_table_privilege('authenticated','public.'||t,'UPDATE') or has_table_privilege('authenticated','public.'||t,'INSERT'))
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL write grants do not match the design '||t||';'; else v_pass:=v_pass+1; end if;
  end loop;

  foreach seat in array seats loop
    perform set_config('request.jwt.claims', json_build_object('sub',uids->>seat,'role','authenticated')::text, true);
    perform set_config('role','authenticated',true);
    execute 'select public.can_open_resident_records()' into got;
    exp := coalesce((allowed->>seat)::boolean,false);
    if got = exp then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL gate %s=%s;',seat,got); end if;
    perform set_config('role','postgres',true);

    for i in 1..array_length(tabs,1) loop
      t := tabs[i][1];
      execute format('select count(*) from public.%I', t) into tot;
      perform set_config('role','authenticated',true);
      begin execute format('select count(*) from public.%I', t) into n; exception when insufficient_privilege then n := 0; end;
      perform set_config('role','postgres',true);
      if tot > 0 then
        if (exp and n = tot) or (not exp and n = 0) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL read %s as %s saw %s of %s;',t,seat,n,tot); end if;
      end if;
      execute format('select to_jsonb(x) - ''id'' from (select * from public.%I limit 1) x', t) into v_payload;
      perform set_config('role','authenticated',true);
      -- update
      v_sqlstate := 'none'; rc := 0;
      begin execute format('update public.%I set id = id where id = (select id from public.%I limit 1)', t, t); get diagnostics rc = row_count;
      exception when others then v_sqlstate := sqlstate; end;
      if tabs[i][2] = 'r' then
        if v_sqlstate = '42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s could UPDATE read-only %s (%s rows=%s);',seat,t,v_sqlstate,rc); end if;
      elsif v_payload is not null then
        if (exp and rc = 1) or (not exp and rc = 0) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL update %s as %s rows=%s;',t,seat,rc); end if;
      end if;
      -- insert
      v_sqlstate := 'none';
      if tabs[i][2] = 'riu' and v_payload is not null then
        begin execute format('insert into public.%I select (jsonb_populate_record(null::public.%I, $1)).*', t, t) using v_payload;
        exception when others then v_sqlstate := sqlstate; end;
        if (exp and v_sqlstate <> '42501') or (not exp and v_sqlstate = '42501') then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL insert %s as %s state=%s;',t,seat,v_sqlstate); end if;
      elsif tabs[i][2] <> 'riu' then
        begin execute format('insert into public.%I select (jsonb_populate_record(null::public.%I, $1)).*', t, t) using v_payload;
        exception when others then v_sqlstate := sqlstate; end;
        if v_sqlstate = '42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s could INSERT into %s (%s);',seat,t,v_sqlstate); end if;
      end if;
      -- delete: nobody
      v_sqlstate := 'none';
      begin execute format('delete from public.%I', t); exception when others then v_sqlstate := sqlstate; end;
      if v_sqlstate = '42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s could DELETE from %s (%s);',seat,t,v_sqlstate); end if;
      perform set_config('role','postgres',true);
    end loop;
  end loop;

  -- ===== FINDING A GROUP: the three compliance-alert functions are closed to every signed-in login and signed out =====
  -- Why: sync_compliance_system_alerts() resolves every open licence alert the CALLER cannot see a licence row for. After this migration a
  -- login outside the seats sees none, so one call used to resolve them all (263 open on live 2026-11-27).
  perform set_config('role','postgres',true);
  v_noprof := gen_random_uuid();   -- a signed-in login that has NO user_profile row
  insert into auth.users (id, instance_id, aud, role, email) values (v_noprof,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','zz-proof-noprofile@example.invalid');
  execute 'set local session_replication_role = replica';
  delete from user_profile where id = v_noprof;
  execute 'set local session_replication_role = origin';
  uids := uids || jsonb_build_object('no_profile', v_noprof);

  select count(*) into v_lic0 from public.system_alert
   where alert_domain = 'compliance' and resolved_at is null and context_key ~ '^lic(602|603|625)_expiry_';

  -- structure: nobody but the owner and service_role holds execute
  foreach fn in array fns loop
    select p.oid into fid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = fn and p.pronargs = 0;
    if not exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = fid), acldefault('f', (select proowner from pg_proc where oid = fid)))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')
      then v_pass_b:=v_pass_b+1; else v_fail_b:=v_fail_b+1; v_rep_b:=v_rep_b||format(' FAIL PUBLIC still has execute on %s;',fn); end if;
    if not has_function_privilege('anon', fid, 'execute') then v_pass_b:=v_pass_b+1; else v_fail_b:=v_fail_b+1; v_rep_b:=v_rep_b||format(' FAIL anon can execute %s;',fn); end if;
    if not has_function_privilege('authenticated', fid, 'execute') then v_pass_b:=v_pass_b+1; else v_fail_b:=v_fail_b+1; v_rep_b:=v_rep_b||format(' FAIL authenticated can execute %s;',fn); end if;
    if has_function_privilege('service_role', fid, 'execute') then v_pass_b:=v_pass_b+1; else v_fail_b:=v_fail_b+1; v_rep_b:=v_rep_b||format(' FAIL service_role lost execute on %s;',fn); end if;
    if has_function_privilege('postgres', fid, 'execute') then v_pass_b:=v_pass_b+1; else v_fail_b:=v_fail_b+1; v_rep_b:=v_rep_b||format(' FAIL postgres lost execute on %s;',fn); end if;
  end loop;

  -- behaviour: every seat (real + simulated), the no-profile login and signed-out are refused on all three, and the open licence alerts do not move
  foreach seat in array (seats || array['no_profile']) loop
    perform set_config('role','postgres',true);
    select count(*) into v_lic_b from public.system_alert
     where alert_domain = 'compliance' and resolved_at is null and context_key ~ '^lic(602|603|625)_expiry_';
    perform set_config('request.jwt.claims', json_build_object('sub',uids->>seat,'role','authenticated')::text, true);
    perform set_config('role','authenticated',true);
    foreach fn in array fns loop
      v_sqlstate := 'none';
      begin execute format('select public.%I()', fn); exception when others then v_sqlstate := sqlstate; end;
      if v_sqlstate = '42501' then v_pass_b:=v_pass_b+1; else v_fail_b:=v_fail_b+1; v_rep_b:=v_rep_b||format(' FAIL %s was not refused on %s (state=%s);',seat,fn,v_sqlstate); end if;
    end loop;
    perform set_config('role','postgres',true);
    select count(*) into v_lic_a from public.system_alert
     where alert_domain = 'compliance' and resolved_at is null and context_key ~ '^lic(602|603|625)_expiry_';
    if v_lic_a = v_lic_b then v_pass_b:=v_pass_b+1; else v_fail_b:=v_fail_b+1; v_rep_b:=v_rep_b||format(' FAIL %s changed open licence alerts %s -> %s;',seat,v_lic_b,v_lic_a); end if;
  end loop;
  perform set_config('role','anon',true);
  foreach fn in array fns loop
    v_sqlstate := 'none';
    begin execute format('select public.%I()', fn); exception when others then v_sqlstate := sqlstate; end;
    if v_sqlstate = '42501' then v_pass_b:=v_pass_b+1; else v_fail_b:=v_fail_b+1; v_rep_b:=v_rep_b||format(' FAIL anon was not refused on %s (state=%s);',fn,v_sqlstate); end if;
  end loop;
  perform set_config('role','postgres',true);
  select count(*) into v_lic_a from public.system_alert
   where alert_domain = 'compliance' and resolved_at is null and context_key ~ '^lic(602|603|625)_expiry_';
  if v_lic_a = v_lic0 then v_pass_b:=v_pass_b+1; else v_fail_b:=v_fail_b+1; v_rep_b:=v_rep_b||format(' FAIL open licence alerts moved %s -> %s across all refused calls;',v_lic0,v_lic_a); end if;

  -- the nightly job's account (postgres) can still run all three. Run LAST in this group because they change alert rows (rolled back with the rest).
  foreach fn in array fns loop
    begin execute format('select public.%I()', fn); v_pass_b:=v_pass_b+1;
    exception when others then v_fail_b:=v_fail_b+1; v_rep_b:=v_rep_b||format(' FAIL postgres cannot run %s: %s;',fn,sqlerrm); end;
  end loop;
  -- service_role: execute right is checked above; an actual call is informational only (not counted)
  perform set_config('role','service_role',true);
  begin perform public.generate_compliance_alerts(); v_info := v_info || ' service_role call generate_compliance_alerts: ok;';
  exception when others then v_info := v_info || format(' service_role call generate_compliance_alerts: %s;',sqlstate); end;
  perform set_config('role','postgres',true);
  v_info := v_info || format(' open licence alerts: before=%s, after the refused calls=%s;', v_lic0, v_lic_a);

  -- the cron path (runs as postgres) still reads the licence tables
  begin perform public.generate_compliance_alerts(); v_pass:=v_pass+1;
  exception when others then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL generate_compliance_alerts as postgres: '||sqlerrm||';'; end;

  -- signed out
  perform set_config('role','anon',true);
  for i in 1..array_length(tabs,1) loop
    v_sqlstate := 'none';
    begin execute format('select count(*) from public.%I', tabs[i][1]) into n; exception when others then v_sqlstate := sqlstate; end;
    if v_sqlstate='42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL anon read %s state=%s;',tabs[i][1],v_sqlstate); end if;
  end loop;
  perform set_config('role','postgres',true);

  raise exception 'PEOPLE-BATCH1 PROOF: pass=% fail=% | FINDING-A GROUP: pass=% fail=% |%| seats=% | %', v_pass, v_fail, v_pass_b, v_fail_b, v_info, srcs::text,
    case when v_fail=0 and v_fail_b=0 then 'ALL PASS' else v_rep || v_rep_b end;
end
$t$;
