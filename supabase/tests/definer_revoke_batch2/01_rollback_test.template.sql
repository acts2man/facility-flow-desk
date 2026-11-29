-- Proof for 20261126045000_definer_revoke_batch2_signed_out.sql. Built into ONE statement by build_proof_batch.sh (the line
-- "-- @@MIGRATION@@" is replaced by the migration run through EXECUTE). One statement = one transaction and it always ends in
-- RAISE EXCEPTION, so nothing persists. The report is in the error text: "RESULT pass=N fail=M ...".
do $proof$
declare
  v_pass int := 0; v_fail int := 0; v_report text := '';
  v_n int; v_oid oid; s text; v_call text;
  v_keep text[] := array['_has_functional_role','_is_accounting_exceptions_leadership','can_override_unavailability','can_run_payout','can_see_task','has_finance_access','is_exec','is_exec_or_home_director','kb_category_visible','ai_dev_session_post','ai_dev_session_set_pr','ai_dev_session_start','ai_dev_session_thread','ai_dev_session_threads','ai_dev_worker_add_cost','ai_dev_worker_claim','ai_dev_worker_event','ai_dev_worker_heartbeat','ai_dev_worker_poll','ai_dev_worker_transition'];
  v_pre_all int; v_pre_nt int; v_pre_tr int; v_now_all int; v_now_nt int; v_now_tr int;
  v_uid text := '11111111-2222-4333-8444-555555555555';
  v_late oid := 'public.run_late_fees(date)'::regprocedure;
  v_regular text[]; v_trigger text[]; v_changed int;
begin
  create temp table _pre_acl as
  select p.oid, p.proacl::text as acl, p.prosecdef as definer, (p.prorettype = 'trigger'::regtype) as is_trigger, p.proname,
         has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec, has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f';
  -- the checks below read this table while running as anon / authenticated / service_role
  grant select on _pre_acl to anon, authenticated, service_role;
  select count(*) filter (where definer and anon_exec), count(*) filter (where definer and anon_exec and not is_trigger), count(*) filter (where definer and anon_exec and is_trigger)
    into v_pre_all, v_pre_nt, v_pre_tr from _pre_acl;

  -- @@MIGRATION@@

  select count(*) filter (where p.prosecdef and has_function_privilege('anon',p.oid,'EXECUTE')),
         count(*) filter (where p.prosecdef and p.prorettype<>'trigger'::regtype and has_function_privilege('anon',p.oid,'EXECUTE')),
         count(*) filter (where p.prosecdef and p.prorettype='trigger'::regtype and has_function_privilege('anon',p.oid,'EXECUTE'))
    into v_now_all, v_now_nt, v_now_tr from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f';

  -- 1. THE COUNT CHECK
  if v_pre_all - v_now_all = 109 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-out-callable owner-rights functions dropped by '||(v_pre_all-v_now_all)||' not 109 ('||v_pre_all||' -> '||v_now_all||')'; end if;
  if v_pre_nt - v_now_nt = 63 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL regular functions dropped by '||(v_pre_nt-v_now_nt)||' not 63'; end if;
  if v_pre_tr - v_now_tr = 46 and v_now_tr = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL trigger functions '||v_pre_tr||' -> '||v_now_tr||', expected 46 -> 0'; end if;

  -- 2. what is still signed-out callable is exactly the 20 deliberately left alone
  select count(*) into v_n from pg_proc p where p.pronamespace='public'::regnamespace and p.prosecdef and p.prokind='f' and has_function_privilege('anon',p.oid,'EXECUTE') and p.proname <> all (v_keep);
  if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL '||v_n||' owner-rights function(s) outside the 20 kept list are still signed-out callable'; end if;
  select count(*) into v_n from pg_proc p where p.pronamespace='public'::regnamespace and p.prosecdef and p.prokind='f' and has_function_privilege('anon',p.oid,'EXECUTE') and p.proname = any (v_keep);
  v_report := v_report||E'\nINFO still signed-out callable (the kept list): '||v_n;

  -- 3. exactly 110 grant lists changed in public (109 + run_late_fees(date)); nothing else
  select count(*) into v_changed from _pre_acl b join pg_proc p on p.oid=b.oid where b.acl is distinct from p.proacl::text;
  if v_changed = 110 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL '||v_changed||' function ACLs changed, expected exactly 110'; end if;
  select count(*) into v_n from _pre_acl b join pg_proc p on p.oid=b.oid where b.proname = any (v_keep) and b.acl is distinct from p.proacl::text;
  if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL a kept function changed: '||v_n; end if;
  select count(*) into v_n from pg_proc where pronamespace='public'::regnamespace and oid not in (select oid from _pre_acl);
  if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL new functions appeared: '||v_n; end if;

  -- 4. signed-in access unchanged for the 109, removed only for run_late_fees(date); service_role and postgres keep everything
  select count(*) into v_n from _pre_acl b join pg_proc p on p.oid=b.oid where b.auth_exec is distinct from has_function_privilege('authenticated',p.oid,'EXECUTE') and p.oid <> v_late;
  if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-in access changed on '||v_n||' function(s) other than run_late_fees(date)'; end if;
  if not has_function_privilege('authenticated', v_late, 'EXECUTE') and has_function_privilege('service_role', v_late, 'EXECUTE') and has_function_privilege('postgres', v_late, 'EXECUTE')
     and not has_function_privilege('anon', v_late, 'EXECUTE') then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL run_late_fees(date) grants are not service_role/postgres only'; end if;
  select count(*) into v_n from _pre_acl b join pg_proc p on p.oid=b.oid where (b.acl is distinct from p.proacl::text) and (not has_function_privilege('service_role',p.oid,'EXECUTE') or not has_function_privilege('postgres',p.oid,'EXECUTE'));
  if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL service_role/postgres lost access on '||v_n; end if;

  -- 5. every cron job that touches a changed function runs as postgres; no signed-in-callable invoker function calls run_late_fees(date)
  select count(*) into v_n from cron.job j where j.username <> 'postgres' and exists (select 1 from _pre_acl b join pg_proc p on p.oid=b.oid where b.acl is distinct from p.proacl::text and j.command ilike '%'||b.proname||'%');
  if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL a cron job that uses a changed function runs as a non-postgres user: '||v_n; end if;
  select count(*) into v_n from pg_proc c where c.pronamespace='public'::regnamespace and c.oid <> v_late and c.prosrc ~* 'run_late_fees\s*\(\s*[^,)]+\)' and c.proname <> 'run_late_fees' and not (c.prosrc ~* 'run_late_fees\s*\([^)]*,');
  if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL '||v_n||' function(s) call the one-argument run_late_fees'; end if;

  -- 6. REAL calls (only if every catalog check above passed)
  if v_fail = 0 then
    -- 6a. signed out: every changed regular function, every trigger function and run_late_fees(date) is refused before any body runs
    for s in select p.oid::regprocedure::text from _pre_acl b join pg_proc p on p.oid=b.oid where b.acl is distinct from p.proacl::text and p.oid <> v_late order by 1 loop
      v_oid := s::regprocedure;
      select 'select '||p.oid::regproc::text||'('||coalesce(string_agg('null::'||t::regtype::text, ',' order by o),'')||')' into v_call
        from pg_proc p left join lateral unnest(p.proargtypes::oid[]) with ordinality as a(t,o) on true where p.oid=v_oid group by p.oid;
      begin
        set local role anon; execute v_call; reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-out ran '||s;
      exception when insufficient_privilege then reset role; v_pass:=v_pass+1;
      when others then reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-out call to '||s||' failed another way: '||sqlstate;
      end;
    end loop;
    reset role;
    -- 6b. signed in with no rights: run_late_fees(date) is refused (catalog check); the others are still allowed (privilege check as that role)
    perform set_config('request.jwt.claims', json_build_object('sub',v_uid,'role','authenticated')::text, true);
    -- run_late_fees(date) is NOT called for real: run_late_fees(date) and run_late_fees(date, boolean) both accept a one-date call,
    -- so the call is ambiguous. Its access is checked from the catalog under each role instead.
    set local role anon;
    v_n := (case when has_function_privilege(current_user, v_late, 'EXECUTE') then 1 else 0 end);
    reset role;
    if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL anon can still run run_late_fees(date)'; end if;
    set local role authenticated;
    v_n := (case when has_function_privilege(current_user, v_late, 'EXECUTE') then 1 else 0 end);
    reset role;
    if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL a signed-in login can still run run_late_fees(date)'; end if;
    set local role service_role;
    v_n := (case when has_function_privilege(current_user, v_late, 'EXECUTE') then 1 else 0 end);
    reset role;
    if v_n = 1 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL service_role cannot run run_late_fees(date)'; end if;
    reset role;
    set local role authenticated;
    select count(*) into v_n from _pre_acl b join pg_proc p on p.oid=b.oid where b.acl is distinct from p.proacl::text and p.oid <> v_late and not has_function_privilege(current_user, p.oid, 'EXECUTE');
    reset role;
    if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-in lost access to '||v_n||' function(s)'; end if;
    -- 6c. service_role can run all 110 (privilege check as that role)
    set local role service_role;
    select count(*) into v_n from _pre_acl b join pg_proc p on p.oid=b.oid where b.acl is distinct from p.proacl::text and not has_function_privilege(current_user, p.oid, 'EXECUTE');
    reset role;
    if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL service_role cannot run '||v_n||' function(s)'; end if;

    -- 6d. a trigger function with anon revoked STILL FIRES when anon writes the table (self-contained test objects, rolled back)
    execute 'create table public._proof_b2_t (x int, y int)';
    execute 'grant insert, select on public._proof_b2_t to anon';
    execute $f$create function public._proof_b2_trg() returns trigger language plpgsql security definer set search_path = public as $b$ begin new.y := 42; return new; end $b$$f$;
    execute 'revoke all on function public._proof_b2_trg() from public, anon';
    execute 'create trigger _proof_b2_trg before insert on public._proof_b2_t for each row execute function public._proof_b2_trg()';
    begin
      set local role anon;
      execute 'insert into public._proof_b2_t (x) values (1)';
      select y into v_n from public._proof_b2_t where x = 1;
      reset role;
      if v_n = 42 then v_pass:=v_pass+1; v_report:=v_report||E'\nINFO trigger fired for a signed-out write even though anon has no EXECUTE on its function';
      else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL the trigger did not fire (y='||coalesce(v_n::text,'null')||')'; end if;
    exception when others then
      reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL trigger test raised '||sqlstate||' '||sqlerrm;
    end;
    reset role;
  else
    v_report := v_report||E'\nSKIPPED real calls because a catalog check failed';
  end if;

  v_report := v_report||E'\nCOUNTS signed-out-callable owner-rights functions (incl. triggers): before '||v_pre_all||' after '||v_now_all||'; regular '||v_pre_nt||' -> '||v_now_nt||'; trigger '||v_pre_tr||' -> '||v_now_tr;
  raise exception E'RESULT pass=% fail=% %', v_pass, v_fail, v_report;
end $proof$;
