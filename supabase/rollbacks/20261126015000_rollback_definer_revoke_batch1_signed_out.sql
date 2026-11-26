-- Rollback for 20261126015000_definer_revoke_batch1_signed_out.sql.
-- Not in supabase/migrations on purpose.
--
-- WHAT IT DOES: grants EXECUTE on all 30 functions back to anon, authenticated and service_role.
--
-- WHAT IT DOES NOT DO: it does NOT recreate the old PUBLIC ("everyone") grant. Where a function had that grant,
-- the effect for anon and for authenticated is the same as before: both roles can run the function again, because
-- each is granted explicitly here. (PUBLIC covers only roles that have no grant of their own, and the two roles
-- that matter, anon and authenticated, both get one.) The grant listing (proacl) will therefore look different from
-- the original, but who can run what is the same.
--
-- This REOPENS 30 owner-rights functions to signed-out callers; use only to undo a confirmed breakage.
do $$
declare
  s text;
  v_all text[] := array[
    'public.edit_payment_amount(uuid,numeric,text)',
    'public.apply_vendor_rules(uuid[],boolean)',
    'public.reconcile_deposit_to_payment(uuid,uuid)',
    'public.bulk_delete_threads_permanent(uuid[])',
    'public.bulk_set_thread_deleted(uuid[],boolean)',
    'public.bulk_set_thread_junk(uuid[],boolean)',
    'public.complete_income_step(uuid,text,text)',
    'public.start_income_pathway(uuid,text,text)',
    'public.sync_resident_billing_flags(uuid)',
    'public.save_insurance_mailing_address(uuid,text,text,text)',
    'public.fire_pcp_alert(text,uuid,text,text,date,text,date,text,text)',
    'public.claim_invoice_number(uuid,uuid,date,uuid,uuid,uuid,date,date,text)',
    'public.claim_invoice_number(text,integer)',
    'public.ensure_mc_lt_billing_on_wrap(uuid,date,numeric)',
    'public.sweep_abandoned_invoice_drafts(integer)',
    'public.verify_insurance_address(uuid,text)',
    'public.notify_collections_worklist(date,boolean)',
    'public.notify_delivery_queues(date,boolean)',
    'public.check_wrapped_unbilled_mc_lt()',
    'public.escalate_stale_unavailability()',
    'public.generate_transportation_payment_tasks(boolean,date)',
    'public.prune_timesheet_link_runs()',
    'public.run_late_fees(date,boolean)',
    'public.promote_alerts_to_tasks(boolean,text[])',
    'public.carry_forward_collections_worklist(date,boolean)',
    'public.generate_insurance_verification_tasks(boolean,date)',
    'public.raise_link_dispatch_alert(uuid,text,integer)',
    'public.recompute_has_matched_payments(uuid)',
    'public.sync_ach_setup_rollup_task()',
    'public.resolve_alert_tasks()'];
begin
  foreach s in array v_all loop
    execute format('grant execute on function %s to anon, authenticated, service_role', s::regprocedure);
  end loop;
end $$;
