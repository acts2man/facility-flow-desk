-- Rollback for 20261125210000: restores the previous (insecure) grants.
-- Not in supabase/migrations on purpose. Restores anon + authenticated + service_role access (the old PUBLIC grant on ten of them is not recreated; anon access alone gives the same behaviour). Reopens 14 SECURITY DEFINER functions to
-- signed-out callers; use only to undo a confirmed breakage.
do $$
declare
  v_names text[] := array[
    'unreconcile_deposit','reconcile_deposit_to_payments','record_bed_lease_payout',
    'stop_bed_lease_payouts','wrap_bed_lease_resident','create_bed_lease_placement',
    'roll_forward_bed_lease_obligations','resolve_promises_to_pay','match_mastercare_remittance',
    'stage_mastercare_weekly_report','build_collections_worklist','get_collections_performance',
    'get_remittance_match_candidates','sweep_bed_lease_payout_alerts'];
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
    where ns.nspname = 'public' and p.proname = any (v_names)
  loop
    execute format('grant execute on function %s to anon, authenticated, service_role', r.sig);
  end loop;
end $$;
