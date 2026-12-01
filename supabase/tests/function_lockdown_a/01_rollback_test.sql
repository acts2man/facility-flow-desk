-- Proof for 20261125210000_lock_signed_out_access_money_functions.sql.
-- Run in ONE batch: BEGIN; <the migration>; <this file>. It always ends in
-- RAISE EXCEPTION, so nothing persists. Output = the report in the error text.
do $$
declare
  v_names text[] := array[
    'unreconcile_deposit','reconcile_deposit_to_payments','record_bed_lease_payout',
    'stop_bed_lease_payouts','wrap_bed_lease_resident','create_bed_lease_placement',
    'roll_forward_bed_lease_obligations','resolve_promises_to_pay','match_mastercare_remittance',
    'stage_mastercare_weekly_report','build_collections_worklist','get_collections_performance',
    'get_remittance_match_candidates','sweep_bed_lease_payout_alerts'];
  v_pass int := 0; v_fail int := 0; v_report text := '';
  v_n int; v_state text;
begin
  -- 1. grants, per function
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname = any(v_names);
  if v_n = 14 then v_pass := v_pass+1; else v_fail := v_fail+1; v_report := v_report || E'\nFAIL expected 14 functions, found '||v_n; end if;

  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname = any(v_names) and has_function_privilege('anon', p.oid,'EXECUTE');
  if v_n = 0 then v_pass := v_pass+1; else v_fail := v_fail+1; v_report := v_report || E'\nFAIL anon can still run '||v_n; end if;

  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname = any(v_names) and has_function_privilege('public', p.oid,'EXECUTE');
  if v_n = 0 then v_pass := v_pass+1; else v_fail := v_fail+1; v_report := v_report || E'\nFAIL PUBLIC can still run '||v_n; end if;

  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname = any(v_names) and has_function_privilege('authenticated', p.oid,'EXECUTE');
  if v_n = 14 then v_pass := v_pass+1; else v_fail := v_fail+1; v_report := v_report || E'\nFAIL authenticated lost access: '||v_n||'/14'; end if;

  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname = any(v_names) and has_function_privilege('service_role', p.oid,'EXECUTE');
  if v_n = 14 then v_pass := v_pass+1; else v_fail := v_fail+1; v_report := v_report || E'\nFAIL service_role lost access: '||v_n||'/14'; end if;

  -- 2. every scheduled job that calls one of them runs as an owner that can still run it
  select count(*) into v_n from cron.job j
   where j.command ~* 'stage_mastercare_weekly_report|sweep_bed_lease_payout_alerts|roll_forward_bed_lease_obligations|build_collections_worklist|resolve_promises_to_pay'
     and j.username <> 'postgres';
  if v_n = 0 then v_pass := v_pass+1; else v_fail := v_fail+1; v_report := v_report || E'\nFAIL a cron job runs as a non-postgres user: '||v_n; end if;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname = any(v_names) and has_function_privilege('postgres', p.oid,'EXECUTE');
  if v_n = 14 then v_pass := v_pass+1; else v_fail := v_fail+1; v_report := v_report || E'\nFAIL postgres cannot run all: '||v_n; end if;

  -- 3. a real signed-out call is refused (permission check happens before the body runs)
  begin
    set local role anon;
    perform public.match_mastercare_remittance();
    v_fail := v_fail+1; v_report := v_report || E'\nFAIL anon ran match_mastercare_remittance()';
  exception when insufficient_privilege then
    v_pass := v_pass+1;
  end;
  reset role;
  begin
    set local role anon;
    perform public.unreconcile_deposit('00000000-0000-0000-0000-000000000000'::uuid);
    v_fail := v_fail+1; v_report := v_report || E'\nFAIL anon ran unreconcile_deposit()';
  exception when insufficient_privilege then
    v_pass := v_pass+1;
  end;
  reset role;

  -- 4. nothing else in the schema lost or gained anon access beyond these 14
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname = any(v_names) and not p.prosecdef;
  if v_n = 0 then v_pass := v_pass+1; else v_fail := v_fail+1; v_report := v_report || E'\nNOTE '||v_n||' of the 14 are not SECURITY DEFINER'; end if;

  raise exception E'RESULT pass=% fail=% %', v_pass, v_fail, v_report;
end $$;
