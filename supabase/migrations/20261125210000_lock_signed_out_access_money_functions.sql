-- Lock the signed-out role (anon) and PUBLIC out of 14 money functions.
--
-- WHY: every one of these functions is SECURITY DEFINER (runs with its owner's
-- rights, so it ignores row security) and was executable by anon and PUBLIC.
-- The RLS batches close the tables, but these functions are a side door: a
-- caller with no login at all could run them. Found in the independent review
-- of Batch A (#1157) and re-checked in live on 2026-11-25.
--
-- WHAT THIS CHANGES: removes EXECUTE from PUBLIC and anon, and grants it
-- explicitly to authenticated and service_role (exactly who has it today minus
-- the signed-out role). Nothing a signed-in user, a cron job (runs as postgres)
-- or an edge function (service_role) does is affected. No function body,
-- table, policy or data is touched.
--
-- WHAT THIS DOES NOT CHANGE (separate, owner decision): role checks INSIDE the
-- functions. A signed-in login of any role can still run them, as today.
--
-- WHO CAN RUN THEM AFTER: authenticated, service_role, postgres. Not anon.
--
-- ROLLBACK: supabase/rollbacks/20261125210000_rollback_lock_signed_out_access_money_functions.sql

do $$
declare
  v_names text[] := array[
    'unreconcile_deposit','reconcile_deposit_to_payments','record_bed_lease_payout',
    'stop_bed_lease_payouts','wrap_bed_lease_resident','create_bed_lease_placement',
    'roll_forward_bed_lease_obligations','resolve_promises_to_pay','match_mastercare_remittance',
    'stage_mastercare_weekly_report','build_collections_worklist','get_collections_performance',
    'get_remittance_match_candidates','sweep_bed_lease_payout_alerts'];
  r record;
  n int := 0;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
    where ns.nspname = 'public' and p.proname = any (v_names)
  loop
    execute format('revoke all on function %s from public, anon', r.sig);
    execute format('grant execute on function %s to authenticated, service_role', r.sig);
    n := n + 1;
  end loop;

  if n <> 14 then
    raise exception 'expected 14 functions, changed %', n;
  end if;

  -- self-check: nobody signed-out can run any of them
  if exists (
    select 1 from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
    where ns.nspname = 'public' and p.proname = any (v_names)
      and (has_function_privilege('anon', p.oid, 'EXECUTE')
        or has_function_privilege('public', p.oid, 'EXECUTE')
        or not has_function_privilege('authenticated', p.oid, 'EXECUTE')
        or not has_function_privilege('service_role', p.oid, 'EXECUTE'))
  ) then
    raise exception 'self-check failed: grants not as intended';
  end if;
end $$;
