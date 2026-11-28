-- SECURITY DEFINER views audit: live dry run. Nothing persists: the batch ends in an unconditional RAISE EXCEPTION,
-- and it contains no BEGIN/COMMIT, so the whole batch is one implicit transaction that Postgres aborts.
--
-- HOW TO RUN (one batch, in this order; `bash supabase/tests/security_definer_views/assemble.sh` prints it):
--   PART A     snapshot "before": fingerprint + what every seat reads from each of the ten views
--   MIGRATION  supabase/migrations/20261128020000_security_definer_views_audit.sql
--   PART B     snapshot "after" + assertions (structure, grants, per-seat rows, writes, service/AI paths)
--   ROLLBACK   supabase/rollbacks/20261128020000_rollback_security_definer_views_audit.sql
--   PART C     the rollback must restore the "before" fingerprint exactly; then RAISE EXCEPTION with the report
--
-- SEATS. Every one of the 8 active logins on 2026-11-28 is REAL (impersonated by user id through request.jwt.claims; no
-- password, no token, no session is touched). Roles with no active login (home_director, caregiver, it_department, a primary
-- resident_services_coordinator, a Workforce-tab editor, a Residents-tab user, a login with no functional role) are SIMULATED
-- inside this rolled-back batch, exactly as supabase/tests/rls_people_staff_pay/01_rollback_test.sql does. Also: anon,
-- service_role, and postgres (the owner, used for totals).
--
-- EXPECTED reading rules (re-derived here from the roles, not from the new function):
--   holds      = primary role executive_director / office_manager / compliance_manager / app_manager / accounting_manager /
--                resident_services_coordinator / placement_agent (owner decision 2026-11-28), OR a "Residents" tab,
--                OR (no functional role AND platform admin)
--   corrections= platform admin OR primary role executive_director / app_manager / it_department / compliance_manager
--   editors    = primary role app_manager / executive_director / office_manager / compliance_manager, OR a "Workforce" tab,
--                OR (no functional role AND platform admin)
--   delivery queue and drift check = nobody signed in (denied, SQLSTATE 42501)
--   billing_profile_operational, staff_directory, staff_role_assignment_directory = every signed-in login, unchanged
--   staff_payroll_adjustment_floor = unchanged (its gate is can_adjust_staff_pay inside the view)

-- ==== PART A: snapshot before ====
create temp table sdv_views (vw text primary key, kind text not null);
insert into sdv_views values
  ('v_delivery_queue','closed'), ('legacy_import_drift_check','closed'),
  ('accounting_corrections_weekly','audit'), ('v_active_resident_holds','holds'),
  ('billing_profile_operational','open'), ('staff_directory','open'), ('staff_role_assignment_directory','open'),
  ('staff_editor','editor'), ('staff_role_assignment_editor','editor'),
  ('staff_payroll_adjustment_floor','floor');
create temp table sdv_seats (ord int generated always as identity, seat text primary key, dbrole text not null, uid uuid,
  src text, primary_role text, tabs text[], platform_role text);
create temp table sdv_matrix (phase text, seat text, vw text, n bigint, err text);
create temp table sdv_fp (phase text, vw text, relopts text, acl_md5 text, def_md5 text);
create temp table sdv_report (k text, v text);

create function pg_temp.sdv_ok(p_ok boolean, p_label text) returns void language plpgsql as $f$
begin insert into sdv_report values (case when coalesce(p_ok, false) then 'PASS' else 'FAIL' end, p_label); end $f$;

create function pg_temp.sdv_fp(p_phase text) returns void language plpgsql as $f$
begin
  insert into sdv_fp
  select p_phase, v.vw, coalesce(array_to_string(c.reloptions, ','), '(none)'),
         md5(coalesce((select string_agg(x, ',' order by x) from unnest(c.relacl::text[]) x), '')),
         md5(pg_get_viewdef(c.oid, true))
    from sdv_views v join pg_class c on c.relname = v.vw and c.relnamespace = 'public'::regnamespace;
end $f$;

create function pg_temp.sdv_run(p_phase text) returns void language plpgsql as $f$
declare s record; v record; n bigint; e text;
begin
  for s in select * from sdv_seats order by ord loop
    for v in select vw from sdv_views order by vw loop
      n := null; e := null;
      begin
        if s.dbrole <> 'postgres' then
          perform set_config('request.jwt.claims',
            case when s.uid is not null then json_build_object('sub', s.uid, 'role', 'authenticated')::text
                 else json_build_object('role', s.dbrole)::text end, true);
          perform set_config('role', s.dbrole, true);
        end if;
        execute format('select count(*) from public.%I', v.vw) into n;
      exception when others then n := null; e := sqlstate;
      end;
      execute 'reset role';
      perform set_config('request.jwt.claims', '', true);
      insert into sdv_matrix values (p_phase, s.seat, v.vw, n, e);
    end loop;
  end loop;
end $f$;

-- one line per view, one number per seat in seat order (x = denied, e = other error)
create function pg_temp.sdv_matrix_text(p_phase text) returns text language sql as $f$
  select string_agg(line, E'\n' order by vw) from (
    select m.vw, rpad(m.vw, 32) || ' ' || string_agg(coalesce(m.n::text, case when m.err = '42501' then 'x' else 'e' || coalesce(m.err,'') end), ' ' order by s.ord) as line
      from sdv_matrix m join sdv_seats s on s.seat = m.seat where m.phase = p_phase group by m.vw) t $f$;

do $a$
declare
  v_uid uuid; v_email text; s text;
  real_ids jsonb := '[["T_troy_app_manager","41e48971-5109-4b7f-b81c-02177f6cf06a"],["N_nina_exec_director","7c46209b-2489-4f63-a2eb-8dacb8e0f1a0"],
    ["E_esther_office_manager","4e2c7f9b-da59-41a4-80e8-711fcaf3c0de"],["D_desiree_accounting_mgr","115f6bc1-ba33-400d-9dc2-c4a0e1c842e0"],
    ["Ju_julie_compliance_mgr","89ee67c1-c54a-499b-856b-17b54e37dea9"],["Pi_pio_compliance_mgr","00e331ef-95d2-4d7a-bed9-96900b569ccf"],
    ["Jo_jose_placement","cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b"],["Mi_mike_placement","56359539-a9af-4918-92ba-e794e1e776f8"]]';
  sims text[] := array['s1_home_director','s2_caregiver','s3_it_department','s4_resident_services','s5_hd_workforce_tab','s6_hd_residents_tab','s7_no_functional_role'];
  j jsonb;
begin
  for j in select * from jsonb_array_elements(real_ids) loop
    insert into sdv_seats (seat, dbrole, uid, src) values (j->>0, 'authenticated', (j->>1)::uuid, 'REAL');
  end loop;
  foreach s in array sims loop
    v_uid := gen_random_uuid(); v_email := 'zz-sdv-' || s || '@example.invalid';
    insert into auth.users (id, instance_id, aud, role, email) values (v_uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', v_email);
    update user_profile set is_active = true where id = v_uid;
    if s in ('s5_hd_workforce_tab', 's6_hd_residents_tab') then
      -- the account-field guard refuses a tab_access change from a session with no administrator login; bypass for this setup row only
      execute 'set local session_replication_role = replica';
      update user_profile set tab_access = case when s = 's5_hd_workforce_tab' then '["Workforce"]'::jsonb else '["Residents"]'::jsonb end where id = v_uid;
      execute 'set local session_replication_role = origin';
    end if;
    if s <> 's7_no_functional_role' then
      insert into functional_assignment (user_email, assigned_role) values (v_email, case s
        when 's1_home_director' then 'home_director' when 's2_caregiver' then 'caregiver' when 's3_it_department' then 'it_department'
        when 's4_resident_services' then 'resident_services_coordinator' else 'home_director' end);
    end if;
    insert into sdv_seats (seat, dbrole, uid, src) values (s, 'authenticated', v_uid, 'SIM');
  end loop;
  insert into sdv_seats (seat, dbrole, src) values ('anon', 'anon', 'ROLE'), ('service_role', 'service_role', 'ROLE'), ('postgres', 'postgres', 'ROLE');
  update sdv_seats ss set
    primary_role  = (select normalize_role(fa.assigned_role) from user_profile up join functional_assignment fa on lower(fa.user_email) = lower(up.email) where up.id = ss.uid limit 1),
    tabs          = (select coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(up.tab_access) = 'array' then up.tab_access else '[]'::jsonb end)), '{}'::text[]) from user_profile up where up.id = ss.uid),
    platform_role = (select up.role from user_profile up where up.id = ss.uid)
   where ss.dbrole = 'authenticated';
  perform pg_temp.sdv_fp('before');
  perform pg_temp.sdv_run('before');
end $a$;

-- ==== PART A2 (only for a read-only BEFORE report; assemble.sh --before-only appends it instead of the rest) ====
-- do $$ begin raise exception E'SDV BEFORE\nseat order: %\n%', (select string_agg(seat || '(' || src || ')', ' ' order by ord) from sdv_seats), pg_temp.sdv_matrix_text('before'); end $$;

-- ==== MIGRATION GOES HERE ====

-- ==== PART B: snapshot after + assertions ====
do $b$
declare
  s record; vv record; a_n bigint; a_e text; b_n bigint; exp_n bigint; ok boolean; tot jsonb;
  holds_aud boolean; audit_ok boolean; edit_ok boolean; allowed boolean; rc int; res jsonb; p text; sid uuid; r record;
begin
  perform pg_temp.sdv_run('after');
  perform pg_temp.sdv_fp('after');

  select jsonb_object_agg(vw, n) into tot from sdv_matrix where phase = 'before' and seat = 'postgres' and n is not null;
  tot := tot || jsonb_build_object('staff_editor', (select count(*) from public.staff),
                                   'staff_role_assignment_editor', (select count(*) from public.staff_role_assignment));

  -- 1. structure ------------------------------------------------------------------------------------------------------
  for vv in select vw from sdv_views where kind in ('closed', 'audit', 'holds') loop
    perform pg_temp.sdv_ok(coalesce((select 'security_invoker=true' = any (reloptions) from pg_class where oid = ('public.' || vv.vw)::regclass), false), vv.vw || ' is security_invoker');
  end loop;
  for vv in select vw from sdv_views where kind in ('open', 'editor', 'floor') loop
    perform pg_temp.sdv_ok(exists (select 1 from sdv_fp b join sdv_fp a on a.vw = b.vw and a.phase = 'after'
        where b.phase = 'before' and b.vw = vv.vw and b.relopts = a.relopts and b.acl_md5 = a.acl_md5 and b.def_md5 = a.def_md5),
      vv.vw || ' untouched (options, ACL and text identical)');
  end loop;
  for vv in select vw from sdv_views loop
    foreach p in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] loop
      perform pg_temp.sdv_ok(not has_table_privilege('anon', 'public.' || vv.vw, p), 'anon has no ' || p || ' on ' || vv.vw);
    end loop;
    perform pg_temp.sdv_ok(not exists (select 1 from pg_class k, aclexplode(coalesce(k.relacl, acldefault('r', k.relowner))) a where k.oid = ('public.' || vv.vw)::regclass and a.grantee = 0),
      'PUBLIC holds nothing on ' || vv.vw);
    foreach p in array array['TRUNCATE','REFERENCES','TRIGGER'] loop
      perform pg_temp.sdv_ok(not has_table_privilege('authenticated', 'public.' || vv.vw, p), 'authenticated has no ' || p || ' on ' || vv.vw);
    end loop;
    if vv.vw not in ('staff_editor', 'staff_role_assignment_editor') then
      foreach p in array array['INSERT','UPDATE','DELETE'] loop
        perform pg_temp.sdv_ok(not has_table_privilege('authenticated', 'public.' || vv.vw, p), 'authenticated has no ' || p || ' on ' || vv.vw);
      end loop;
    end if;
  end loop;
  foreach p in array array['v_delivery_queue', 'legacy_import_drift_check'] loop
    perform pg_temp.sdv_ok(not has_table_privilege('authenticated', 'public.' || p, 'SELECT'), 'authenticated cannot SELECT ' || p);
    perform pg_temp.sdv_ok(has_table_privilege('service_role', 'public.' || p, 'SELECT'), 'service_role keeps SELECT on ' || p);
  end loop;
  foreach p in array array['accounting_corrections_weekly', 'v_active_resident_holds'] loop
    perform pg_temp.sdv_ok(has_table_privilege('authenticated', 'public.' || p, 'SELECT'), 'authenticated keeps SELECT on ' || p);
    perform pg_temp.sdv_ok(not has_table_privilege('authenticated', 'public.' || p, 'MAINTAIN'), 'authenticated has no MAINTAIN on ' || p);
  end loop;
  perform pg_temp.sdv_ok(has_table_privilege('ai_readonly_reader', 'public.v_active_resident_holds', 'SELECT'), 'ai_readonly_reader keeps SELECT on v_active_resident_holds');
  perform pg_temp.sdv_ok((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'v_active_resident_holds') = 14, 'v_active_resident_holds still has 14 columns');
  perform pg_temp.sdv_ok(not has_function_privilege('anon', 'public.can_view_resident_holds()', 'EXECUTE')
    and not exists (select 1 from pg_proc q, aclexplode(coalesce(q.proacl, acldefault('f', q.proowner))) a where q.oid = 'public.can_view_resident_holds()'::regprocedure and a.grantee = 0),
    'can_view_resident_holds: anon / PUBLIC cannot execute');
  perform pg_temp.sdv_ok(has_function_privilege('authenticated', 'public.can_view_resident_holds()', 'EXECUTE')
    and has_function_privilege('service_role', 'public.can_view_resident_holds()', 'EXECUTE')
    and has_function_privilege('ai_readonly_reader', 'public.can_view_resident_holds()', 'EXECUTE'), 'can_view_resident_holds: authenticated, service_role, ai_readonly_reader can execute');

  -- 2. what every seat reads ------------------------------------------------------------------------------------------
  for s in select * from sdv_seats where dbrole = 'authenticated' loop
    holds_aud := s.primary_role in ('executive_director','office_manager','compliance_manager','app_manager','accounting_manager','resident_services_coordinator','placement_agent')
                 or 'Residents' = any (s.tabs) or (s.primary_role is null and s.platform_role = 'admin');
    audit_ok  := s.platform_role = 'admin' or s.primary_role in ('executive_director','app_manager','it_department','compliance_manager');
    edit_ok   := s.primary_role in ('app_manager','executive_director','office_manager','compliance_manager')
                 or 'Workforce' = any (s.tabs) or (s.primary_role is null and s.platform_role = 'admin');
    for vv in select * from sdv_views loop
      select n, err into a_n, a_e from sdv_matrix m where m.phase = 'after' and m.seat = s.seat and m.vw = vv.vw;
      select n into b_n from sdv_matrix m where m.phase = 'before' and m.seat = s.seat and m.vw = vv.vw;
      exp_n := case vv.kind
        when 'holds'  then case when holds_aud then (tot->>vv.vw)::bigint else 0 end
        when 'audit'  then case when audit_ok then (tot->>vv.vw)::bigint else 0 end
        when 'editor' then case when edit_ok then (tot->>vv.vw)::bigint else 0 end
        when 'open'   then (tot->>vv.vw)::bigint
        else null end;
      if vv.kind = 'closed' then ok := a_n is null and a_e = '42501';
      elsif vv.kind = 'floor' then ok := a_e is null and a_n is not distinct from b_n;
      else ok := a_e is null and a_n is not distinct from exp_n; end if;
      if vv.kind in ('open', 'editor', 'floor') then ok := ok and a_n is not distinct from b_n; end if;
      perform pg_temp.sdv_ok(ok, format('%s reads %s: after=%s before=%s expected=%s', s.seat, vv.vw, coalesce(a_n::text, 'denied:' || a_e), coalesce(b_n::text, 'denied'), coalesce(exp_n::text, 'denied')));
    end loop;
  end loop;
  -- anon: nothing, before and after
  for vv in select vw from sdv_views loop
    perform pg_temp.sdv_ok((select bool_and(m.n is null and m.err = '42501') from sdv_matrix m where m.seat = 'anon' and m.vw = vv.vw), 'anon denied on ' || vv.vw || ' (before and after)');
  end loop;
  -- service_role and the owner keep the full contents of every view that does not gate on a login
  for s in select * from sdv_seats where dbrole in ('service_role', 'postgres') loop
    for vv in select * from sdv_views where kind in ('closed', 'audit', 'holds', 'open') loop
      select n into a_n from sdv_matrix m where m.phase = 'after' and m.seat = s.seat and m.vw = vv.vw;
      perform pg_temp.sdv_ok(a_n is not distinct from (tot->>vv.vw)::bigint, format('%s reads all of %s (%s)', s.seat, vv.vw, a_n));
    end loop;
  end loop;

  -- 3. writes through the two editor views and the floor view ---------------------------------------------------------
  select id into sid from public.staff order by id limit 1;
  for s in select * from sdv_seats where seat in ('s2_caregiver', 's5_hd_workforce_tab', 'Mi_mike_placement', 'E_esther_office_manager') loop
    edit_ok := s.primary_role in ('app_manager','executive_director','office_manager','compliance_manager') or 'Workforce' = any (s.tabs);
    allowed := false;
    begin
      perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', 'authenticated')::text, true);
      perform set_config('role', 'authenticated', true);
      insert into public.staff_editor (first_name, last_name) values ('zz-sdv', 'zz-sdv');
      allowed := true;
      raise exception 'sdv_undo';
    exception when others then null;
    end;
    execute 'reset role';
    perform pg_temp.sdv_ok(allowed = edit_ok, format('%s INSERT through staff_editor: allowed=%s expected=%s', s.seat, allowed, edit_ok));
    rc := -1;
    begin
      perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', 'authenticated')::text, true);
      perform set_config('role', 'authenticated', true);
      update public.staff_editor set notes = notes where id = sid;
      get diagnostics rc = row_count;
      raise exception 'sdv_undo';
    exception when others then null;
    end;
    execute 'reset role';
    perform pg_temp.sdv_ok(rc = case when edit_ok then 1 else 0 end, format('%s UPDATE through staff_editor touched %s row(s), expected %s', s.seat, rc, case when edit_ok then 1 else 0 end));
    allowed := false;
    begin
      perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', 'authenticated')::text, true);
      perform set_config('role', 'authenticated', true);
      update public.v_active_resident_holds set notes = notes where false;
      allowed := true;
    exception when others then null;
    end;
    execute 'reset role';
    perform pg_temp.sdv_ok(not allowed, s.seat || ' cannot write through v_active_resident_holds');
  end loop;
  perform set_config('request.jwt.claims', '', true);

  -- 4. server paths that do not go through a login ------------------------------------------------------------------
  -- The result is captured while switched to the other role; it is recorded only after `reset role`, because
  -- service_role cannot write the temp report table.
  res := null; p := null;
  begin
    perform set_config('role', 'service_role', true);
    res := public.ai_readonly_query('select count(*)::int as c from public.v_active_resident_holds');
  exception when others then p := sqlstate || ' ' || sqlerrm;
  end;
  execute 'reset role';
  perform pg_temp.sdv_ok(p is null and res::text like '%' || (tot->>'v_active_resident_holds') || '%' and res::text not ilike '%error%',
    'ai_readonly_query reads v_active_resident_holds as ai_readonly_reader: ' || coalesce(p, left(res::text, 120)));
  res := null; p := null;
  begin
    perform set_config('role', 'service_role', true);
    res := public.notify_delivery_queues(null, true);
  exception when others then p := sqlstate || ' ' || sqlerrm;
  end;
  execute 'reset role';
  perform pg_temp.sdv_ok(p is null and coalesce((res->>'items')::int, -1) = (tot->>'v_delivery_queue')::int,
    'notify_delivery_queues(null, true) as service_role still counts the delivery queue: ' || coalesce(p, left(res::text, 120)));
  res := null; p := null;
  begin
    res := public.notify_delivery_queues(null, true);
  exception when others then p := sqlstate || ' ' || sqlerrm;
  end;
  perform pg_temp.sdv_ok(p is null and coalesce((res->>'items')::int, -1) = (tot->>'v_delivery_queue')::int,
    'notify_delivery_queues(null, true) as the owner (the cron path) still counts the delivery queue: ' || coalesce(p, left(res::text, 120)));
end $b$;

-- ==== ROLLBACK GOES HERE ====

-- ==== PART C: the rollback restores the "before" fingerprint; report ====
do $c$
declare
  pass int; fail int; fails text; fp text; legend text; rb text;
begin
  perform pg_temp.sdv_fp('restored');
  perform pg_temp.sdv_ok(not exists (select 1 from pg_proc where proname = 'can_view_resident_holds' and pronamespace = 'public'::regnamespace), 'rollback drops can_view_resident_holds');
  perform pg_temp.sdv_ok(not exists (select 1 from sdv_fp b left join sdv_fp r on r.vw = b.vw and r.phase = 'restored'
       where b.phase = 'before' and (r.vw is null or r.relopts <> b.relopts or r.acl_md5 <> b.acl_md5 or r.def_md5 <> b.def_md5)),
    'rollback restores every view: options, ACL and text identical to before');
  select count(*) filter (where k = 'PASS'), count(*) filter (where k = 'FAIL'), coalesce(string_agg(v, E'\n  ') filter (where k = 'FAIL'), 'none')
    into pass, fail, fails from sdv_report;
  select string_agg(format('%-32s %-24s -> %-24s acl:%s def:%s', b.vw, b.relopts, a.relopts,
           case when a.acl_md5 = b.acl_md5 then 'same' else left(b.acl_md5,6) || '->' || left(a.acl_md5,6) end,
           case when a.def_md5 = b.def_md5 then 'same' else left(b.def_md5,6) || '->' || left(a.def_md5,6) end), E'\n' order by b.vw)
    into fp from sdv_fp b join sdv_fp a on a.vw = b.vw and a.phase = 'after' where b.phase = 'before';
  select string_agg(seat || '(' || src || ')', ' ' order by ord) into legend from sdv_seats;
  raise exception E'SDV RESULT pass=% fail=%\nFAILS:\n  %\nFINGERPRINT before -> after (in transaction):\n%\nSEAT ORDER: %\nREADS BEFORE (x = denied):\n%\nREADS AFTER:\n%',
    pass, fail, fails, fp, legend, pg_temp.sdv_matrix_text('before'), pg_temp.sdv_matrix_text('after');
end $c$;
