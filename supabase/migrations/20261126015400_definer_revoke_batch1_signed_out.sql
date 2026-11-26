-- Lock the signed-out role (anon) and PUBLIC out of 30 owner-rights (SECURITY DEFINER) functions,
-- and take signed-in access (authenticated) away from the 16 that no signed-in screen needs.
--
-- WHY: these functions run with their owner's rights, so they ignore row security. Each was executable by
-- anon and PUBLIC, i.e. by someone with no login at all, and none of them checks who is calling. Measured
-- live on 2026-11-26: 113 non-trigger SECURITY DEFINER functions in public were executable by anon.
-- (The earlier "159" also counted 46 trigger functions, which cannot be called directly.)
--
-- GROUP A - 14 functions that CHANGE data and ARE used by signed-in screens (money, thread deletion,
-- invoices, billing, bank coding, resident income / insurance / PCP). PUBLIC and anon are removed.
-- authenticated and service_role keep EXECUTE exactly as today.
--   edit_payment_amount, apply_vendor_rules, reconcile_deposit_to_payment, bulk_delete_threads_permanent,
--   bulk_set_thread_deleted, bulk_set_thread_junk, complete_income_step, start_income_pathway,
--   sync_resident_billing_flags, save_insurance_mailing_address, fire_pcp_alert,
--   claim_invoice_number (2 versions), ensure_mc_lt_billing_on_wrap.
--
-- GROUP B - 2 functions that nothing calls (no src/ file, no live edge function, no cron job, no other
-- database function; re-checked live 2026-11-26): sweep_abandoned_invoice_drafts, verify_insurance_address.
-- PUBLIC, anon AND authenticated are removed. Only service_role (and the owner, postgres) can run them.
--
-- GROUP C - 14 scheduler-style functions. They are run by pg_cron as postgres, or by other owner-rights
-- functions or triggers. No src/ file and no live edge function calls them with a signed-in token.
-- PUBLIC, anon AND authenticated are removed. Only service_role (and the owner, postgres) can run them.
--   notify_collections_worklist, notify_delivery_queues, check_wrapped_unbilled_mc_lt,
--   escalate_stale_unavailability, generate_transportation_payment_tasks, prune_timesheet_link_runs,
--   run_late_fees(date, boolean), promote_alerts_to_tasks, carry_forward_collections_worklist,
--   generate_insurance_verification_tasks, raise_link_dispatch_alert, recompute_has_matched_payments,
--   sync_ach_setup_rollup_task, resolve_alert_tasks.
--
-- WHAT THIS DOES NOT CHANGE: no function body, table, policy or data. record_email_delivery_event,
-- run_collections_automation, the 11 ai_dev_* token functions and the nine yes/no helper functions
-- (has_finance_access etc.) are deliberately NOT touched. Role checks INSIDE the group A functions are a
-- separate decision (proposals only); a signed-in login of any role can still run group A, as today.
--
-- WHO CAN RUN THEM AFTER:
--   group A: authenticated, service_role, postgres. Not anon, not PUBLIC.
--   groups B and C: service_role, postgres. Not anon, not PUBLIC, not authenticated.
--
-- VERIFY AFTER MERGE (merging is not applying): the count of signed-out-callable non-trigger SECURITY
-- DEFINER functions in public drops by exactly 30 (113 -> 83), and the count signed-in callable drops by
-- exactly 16. Proof: supabase/tests/definer_revoke_batch1/01_rollback_test.sql.
--
-- ROLLBACK: supabase/rollbacks/20261126015400_rollback_definer_revoke_batch1_signed_out.sql

do $$
declare
  v_a text[] := array[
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
    'public.ensure_mc_lt_billing_on_wrap(uuid,date,numeric)'];
  v_b text[] := array[
    'public.sweep_abandoned_invoice_drafts(integer)',
    'public.verify_insurance_address(uuid,text)'];
  v_c text[] := array[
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
  s text;
  v_sig regprocedure;
begin
  -- group A: signed-out and PUBLIC out; signed-in and service_role keep access
  foreach s in array v_a loop
    v_sig := s::regprocedure;               -- raises if the function does not exist
    execute format('revoke all on function %s from public, anon', v_sig);
    execute format('grant execute on function %s to authenticated, service_role', v_sig);
  end loop;

  -- groups B and C: signed-out, PUBLIC and signed-in out; service_role keeps access
  foreach s in array (v_b || v_c) loop
    v_sig := s::regprocedure;
    execute format('revoke all on function %s from public, anon, authenticated', v_sig);
    execute format('grant execute on function %s to service_role', v_sig);
  end loop;

  -- self-check: every one of the 30 is SECURITY DEFINER and not a trigger, and the grants are as intended
  if exists (
    select 1 from unnest(v_a || v_b || v_c) u(sig)
    join pg_proc p on p.oid = u.sig::regprocedure
    where not p.prosecdef or p.prorettype = 'trigger'::regtype
       or has_function_privilege('anon', p.oid, 'EXECUTE')
       or has_function_privilege('public', p.oid, 'EXECUTE')
       or not has_function_privilege('service_role', p.oid, 'EXECUTE')
  ) then
    raise exception 'self-check failed: signed-out access remains, or service_role lost access, on a batch function';
  end if;
  if exists (
    select 1 from unnest(v_a) u(sig)
    where not has_function_privilege('authenticated', u.sig::regprocedure, 'EXECUTE')
  ) then
    raise exception 'self-check failed: a group A function lost signed-in access';
  end if;
  if exists (
    select 1 from unnest(v_b || v_c) u(sig)
    where has_function_privilege('authenticated', u.sig::regprocedure, 'EXECUTE')
  ) then
    raise exception 'self-check failed: a group B/C function is still signed-in callable';
  end if;
end $$;
