-- Proof for 20261126015000_definer_revoke_batch1_signed_out.sql.
-- Run in ONE batch, built by supabase/tests/definer_revoke_batch1/build_proof_batch.sh:
--   BEGIN; <00_snapshot_before.sql>; <the migration>; <this file>
-- This file always ends in RAISE EXCEPTION, so the whole batch rolls back and nothing persists. The report
-- is in the error text: "RESULT pass=N fail=M ...". fail must be 0.
do $$
declare
  v_a text[] := array[
    'public.edit_payment_amount(uuid,numeric,text)','public.apply_vendor_rules(uuid[],boolean)',
    'public.reconcile_deposit_to_payment(uuid,uuid)','public.bulk_delete_threads_permanent(uuid[])',
    'public.bulk_set_thread_deleted(uuid[],boolean)','public.bulk_set_thread_junk(uuid[],boolean)',
    'public.complete_income_step(uuid,text,text)','public.start_income_pathway(uuid,text,text)',
    'public.sync_resident_billing_flags(uuid)','public.save_insurance_mailing_address(uuid,text,text,text)',
    'public.fire_pcp_alert(text,uuid,text,text,date,text,date,text,text)',
    'public.claim_invoice_number(uuid,uuid,date,uuid,uuid,uuid,date,date,text)',
    'public.claim_invoice_number(text,integer)','public.ensure_mc_lt_billing_on_wrap(uuid,date,numeric)'];
  v_bc text[] := array[
    'public.sweep_abandoned_invoice_drafts(integer)','public.verify_insurance_address(uuid,text)',
    'public.notify_collections_worklist(date,boolean)','public.notify_delivery_queues(date,boolean)',
    'public.check_wrapped_unbilled_mc_lt()','public.escalate_stale_unavailability()',
    'public.generate_transportation_payment_tasks(boolean,date)','public.prune_timesheet_link_runs()',
    'public.run_late_fees(date,boolean)','public.promote_alerts_to_tasks(boolean,text[])',
    'public.carry_forward_collections_worklist(date,boolean)',
    'public.generate_insurance_verification_tasks(boolean,date)',
    'public.raise_link_dispatch_alert(uuid,text,integer)','public.recompute_has_matched_payments(uuid)',
    'public.sync_ach_setup_rollup_task()','public.resolve_alert_tasks()'];
  v_all text[];
  v_pass int := 0; v_fail int := 0; v_report text := '';
  v_n int; v_pre_anon int; v_pre_auth int; v_now_anon int; v_now_auth int;
  s text; v_oid oid; v_call text; v_sig text;
  r record;
  v_uid text := '11111111-2222-4333-8444-555555555555';
  procedure_ok boolean;
begin
  v_all := v_a || v_bc;

  -- 0. the lists are what they claim to be
  if array_length(v_a,1)=14 and array_length(v_bc,1)=16 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL list sizes'; end if;

  -- 1. THE COUNT CHECK: signed-out callable owner-rights non-trigger functions dropped by exactly 30; signed-in by exactly 16
  select count(*) into v_pre_anon from _pre_acl where definer and not is_trigger and anon_exec;
  select count(*) into v_pre_auth from _pre_acl where definer and not is_trigger and auth_exec;
  select count(*) into v_now_anon from pg_proc p where p.pronamespace='public'::regnamespace and p.prosecdef and p.prorettype<>'trigger'::regtype and p.prokind='f' and has_function_privilege('anon',p.oid,'EXECUTE');
  select count(*) into v_now_auth from pg_proc p where p.pronamespace='public'::regnamespace and p.prosecdef and p.prorettype<>'trigger'::regtype and p.prokind='f' and has_function_privilege('authenticated',p.oid,'EXECUTE');
  if v_pre_anon - v_now_anon = 30 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-out count dropped by '||(v_pre_anon-v_now_anon)||' not 30 ('||v_pre_anon||' -> '||v_now_anon||')'; end if;
  if v_pre_auth - v_now_auth = 16 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-in count dropped by '||(v_pre_auth-v_now_auth)||' not 16 ('||v_pre_auth||' -> '||v_now_auth||')'; end if;

  -- 2. the set of functions that lost signed-out access is exactly the 30 listed, and no other grant anywhere in public changed
  select count(*) into v_n from _pre_acl b join pg_proc p on p.oid=b.oid
   where b.anon_exec and not has_function_privilege('anon',p.oid,'EXECUTE')
     and p.oid::regprocedure::text <> all (select (x::regprocedure)::text from unnest(v_all) x);
  if v_n=0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL '||v_n||' function(s) outside the list lost signed-out access'; end if;
  select count(*) into v_n from _pre_acl b join pg_proc p on p.oid=b.oid where b.acl is distinct from p.proacl::text;
  if v_n=30 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL '||v_n||' function ACLs changed in public, expected exactly 30'; end if;
  select count(*) into v_n from pg_proc where pronamespace='public'::regnamespace and oid not in (select oid from _pre_acl);
  if v_n=0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL new functions appeared: '||v_n; end if;

  -- 3. grants per function, per role (catalog checks)
  foreach s in array v_all loop
    v_oid := s::regprocedure;
    if has_function_privilege('anon',v_oid,'EXECUTE') or has_function_privilege('public',v_oid,'EXECUTE') then v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-out can still run '||s;
    elsif not has_function_privilege('service_role',v_oid,'EXECUTE') or not has_function_privilege('postgres',v_oid,'EXECUTE') then v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL service_role/postgres lost access to '||s;
    else v_pass:=v_pass+1; end if;
  end loop;
  foreach s in array v_a loop
    if has_function_privilege('authenticated',s::regprocedure,'EXECUTE') then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-in lost access to '||s; end if;
  end loop;
  foreach s in array v_bc loop
    if has_function_privilege('authenticated',s::regprocedure,'EXECUTE') then v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-in can still run '||s; else v_pass:=v_pass+1; end if;
  end loop;

  -- 4. things deliberately NOT touched are unchanged and still reachable as before
  select count(*) into v_n from _pre_acl b join pg_proc p on p.oid=b.oid
   where p.proname in ('record_email_delivery_event','run_collections_automation','has_finance_access','can_run_payout','is_exec',
     'ai_dev_worker_claim','ai_dev_session_post') and b.acl is distinct from p.proacl::text;
  if v_n=0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL an excluded function changed: '||v_n; end if;

  -- 5. every cron job that calls one of the scheduler functions runs as postgres, which can still run them
  select count(*) into v_n from cron.job j where j.command ~* 'notify_collections_worklist|notify_delivery_queues|check_wrapped_unbilled_mc_lt|escalate_stale_unavailability|generate_transportation_payment_tasks|prune_timesheet_link_runs|run_late_fees|promote_alerts_to_tasks|carry_forward_collections_worklist|generate_insurance_verification_tasks' and j.username <> 'postgres';
  if v_n=0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL a cron job runs as a non-postgres user: '||v_n; end if;
  select count(*) into v_n from cron.job j where j.command ~* 'notify_collections_worklist|notify_delivery_queues|check_wrapped_unbilled_mc_lt|escalate_stale_unavailability|generate_transportation_payment_tasks|prune_timesheet_link_runs|run_late_fees|promote_alerts_to_tasks|carry_forward_collections_worklist|generate_insurance_verification_tasks';
  v_report := v_report||E'\nINFO cron jobs calling the scheduler functions: '||v_n;

  -- 6. no signed-in-context caller (invoker function, or invoker trigger) depends on a group B/C function
  select count(*) into v_n from pg_proc c
   where c.pronamespace='public'::regnamespace and not c.prosecdef
     and has_function_privilege('authenticated',c.oid,'EXECUTE')
     and exists (select 1 from unnest(v_bc) x join pg_proc t on t.oid=x::regprocedure
                 where c.prosrc ~* ('(^|[^a-z0-9_])'||t.proname||'\s*\(') and c.oid<>t.oid);
  if v_n=0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL '||v_n||' signed-in-callable invoker function(s) reference a group B/C function'; end if;

  -- 7. REAL calls. Only when every catalog check above passed, so a failed revoke cannot run job bodies.
  if v_fail = 0 then
    -- 7a. signed-out: every one of the 30 is refused before its body runs (arguments are all NULL)
    foreach s in array v_all loop
      v_oid := s::regprocedure;
      select 'select '||p.oid::regproc::text||'('||coalesce(string_agg('null::'||t::regtype::text, ',' order by o),'')||')'
        into v_call
        from pg_proc p left join lateral unnest(p.proargtypes::oid[]) with ordinality as a(t,o) on true where p.oid=v_oid group by p.oid;
      begin
        set local role anon;
        execute v_call;
        reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-out ran '||s;
      exception when insufficient_privilege then
        reset role; v_pass:=v_pass+1;
      when others then
        reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-out call to '||s||' failed for another reason: '||sqlstate;
      end;
    end loop;
    reset role;

    -- 7b. signed in with NO rights (a login that is nobody's seat): group B/C refused, group A still runs
    perform set_config('request.jwt.claims', json_build_object('sub',v_uid,'role','authenticated')::text, true);
    foreach s in array v_bc loop
      v_oid := s::regprocedure;
      select 'select '||p.oid::regproc::text||'('||coalesce(string_agg('null::'||t::regtype::text, ',' order by o),'')||')'
        into v_call
        from pg_proc p left join lateral unnest(p.proargtypes::oid[]) with ordinality as a(t,o) on true where p.oid=v_oid group by p.oid;
      begin
        set local role authenticated;
        execute v_call;
        reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-in no-rights ran '||s;
      exception when insufficient_privilege then
        reset role; v_pass:=v_pass+1;
      when others then
        reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-in call to '||s||' failed for another reason: '||sqlstate;
      end;
    end loop;
    reset role;
    -- group A for the same login: effective-role privilege check for all 14, and real calls for the four that are harmless with empty input
    set local role authenticated;
    foreach s in array v_a loop
      if has_function_privilege(current_user, s::regprocedure, 'EXECUTE') then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-in cannot run '||s; end if;
    end loop;
    reset role;
    begin
      set local role authenticated;
      perform public.bulk_set_thread_deleted(array[]::uuid[], false);
      perform public.bulk_set_thread_junk(array[]::uuid[], false);
      perform public.apply_vendor_rules(array[]::uuid[], true);
      reset role; v_pass:=v_pass+1;
    exception when others then
      reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-in empty-input calls to group A failed: '||sqlstate||' '||sqlerrm;
    end;
    reset role;
    -- bulk_delete_threads_permanent already fails TODAY, before this migration, with 42883 "operator does not exist:
    -- text = uuid" (verified live 2026-11-26): it compares a text thread_id with a uuid[]. That is a separate, existing
    -- defect and is NOT touched here. What this proves: a signed-in login reaches the body (is not refused with 42501).
    begin
      set local role authenticated;
      perform public.bulk_delete_threads_permanent(array[]::uuid[]);
      reset role; v_pass:=v_pass+1;
    exception when insufficient_privilege then
      reset role; v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL signed-in was refused bulk_delete_threads_permanent';
    when others then
      reset role; v_pass:=v_pass+1; v_report:=v_report||E'\nINFO bulk_delete_threads_permanent reaches its body for a signed-in login and then fails with '||sqlstate||' (existing defect, same before the migration)';
    end;
    reset role;

    -- 7c. the intended seats for B and C: service_role (effective-role check) and postgres (owner)
    set local role service_role;
    foreach s in array v_all loop
      if has_function_privilege(current_user, s::regprocedure, 'EXECUTE') then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL service_role cannot run '||s; end if;
    end loop;
    reset role;
  else
    v_report := v_report||E'\nSKIPPED real calls because a catalog check failed';
  end if;

  v_report := v_report||E'\nCOUNTS signed-out-callable definer non-trigger functions: before '||v_pre_anon||' after '||v_now_anon||' (drop '||(v_pre_anon-v_now_anon)||'); signed-in-callable: before '||v_pre_auth||' after '||v_now_auth||' (drop '||(v_pre_auth-v_now_auth)||')';
  raise exception E'RESULT pass=% fail=% %', v_pass, v_fail, v_report;
end $$;
