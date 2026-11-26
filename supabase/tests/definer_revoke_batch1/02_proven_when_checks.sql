-- "Proven when" checks for 20261126015400_definer_revoke_batch1_signed_out.sql. READ-ONLY (SELECTs only).
-- Run these AFTER the merge, once the ledger shows the version (merging is not applying).

-- CHECK 1. The migration reached production. Expect 1 row.
select version, name, created_by from supabase_migrations.schema_migrations where version = '20261126015400';

-- CHECK 2. The count. Expect 83 (it was 113 before). If another pull request that also closes signed-out access has
-- merged in between, this can be lower; CHECK 3 is then the deciding one.
select count(*) as signed_out_callable_owner_rights_functions
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.prorettype <> 'trigger'::regtype
  and p.prokind = 'f' and has_function_privilege('anon', p.oid, 'EXECUTE');

-- CHECK 3. The 30 functions, one row each. Expect 30 rows, signed_out_can_run = false on every row, and
-- signed_in_can_run = false on exactly 16 rows (the 2 unused and the 14 scheduler functions).
select s.sig,
       has_function_privilege('anon', s.sig::regprocedure, 'EXECUTE') as signed_out_can_run,
       has_function_privilege('authenticated', s.sig::regprocedure, 'EXECUTE') as signed_in_can_run,
       has_function_privilege('service_role', s.sig::regprocedure, 'EXECUTE') as service_role_can_run
from unnest(array[
  'public.edit_payment_amount(uuid,numeric,text)','public.apply_vendor_rules(uuid[],boolean)',
  'public.reconcile_deposit_to_payment(uuid,uuid)','public.bulk_delete_threads_permanent(uuid[])',
  'public.bulk_set_thread_deleted(uuid[],boolean)','public.bulk_set_thread_junk(uuid[],boolean)',
  'public.complete_income_step(uuid,text,text)','public.start_income_pathway(uuid,text,text)',
  'public.sync_resident_billing_flags(uuid)','public.save_insurance_mailing_address(uuid,text,text,text)',
  'public.fire_pcp_alert(text,uuid,text,text,date,text,date,text,text)',
  'public.claim_invoice_number(uuid,uuid,date,uuid,uuid,uuid,date,date,text)',
  'public.claim_invoice_number(text,integer)','public.ensure_mc_lt_billing_on_wrap(uuid,date,numeric)',
  'public.sweep_abandoned_invoice_drafts(integer)','public.verify_insurance_address(uuid,text)',
  'public.notify_collections_worklist(date,boolean)','public.notify_delivery_queues(date,boolean)',
  'public.check_wrapped_unbilled_mc_lt()','public.escalate_stale_unavailability()',
  'public.generate_transportation_payment_tasks(boolean,date)','public.prune_timesheet_link_runs()',
  'public.run_late_fees(date,boolean)','public.promote_alerts_to_tasks(boolean,text[])',
  'public.carry_forward_collections_worklist(date,boolean)','public.generate_insurance_verification_tasks(boolean,date)',
  'public.raise_link_dispatch_alert(uuid,text,integer)','public.recompute_has_matched_payments(uuid)',
  'public.sync_ach_setup_rollup_task()','public.resolve_alert_tasks()']) as s(sig)
order by 1;

-- CHECK 4. The next scheduled late-fee / collections jobs still ran. Replace the timestamp with the time CHECK 2 first
-- returned the new number (any timezone, e.g. '2026-11-27 06:00:00-08'). Expect every row to show ran_after = true and
-- status = 'succeeded'. Schedules (UTC): run-collections-automation-daily 14:30, carry-forward-collections-worklist
-- 14:44, notify-collections-worklist 14:50, run-late-fees-daily 15:15 - so the first full check is the morning after.
with p as (select '2026-11-27 00:00:00-08'::timestamptz as applied_after)
select j.jobname, j.schedule, j.username,
       d.start_time, d.status, left(d.return_message, 80) as message,
       (d.start_time > p.applied_after) as ran_after
from cron.job j cross join p
left join lateral (select * from cron.job_run_details x where x.jobid = j.jobid order by x.start_time desc limit 1) d on true
where j.jobname in ('run-late-fees-daily','run-collections-automation-daily','carry-forward-collections-worklist',
                    'notify-collections-worklist','notify-delivery-queues','promote-alerts-to-tasks')
order by j.jobname;
