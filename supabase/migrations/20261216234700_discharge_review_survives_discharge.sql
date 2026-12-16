-- Discharge billing review tasks must survive the discharge they exist for.
--
-- discharge_resident() resolves every open system_alert for the resident, and the daily
-- resolve_alert_tasks() (cron 37, via promote_alerts_to_tasks) then cancels any open task whose
-- linked alert is resolved. So the discharge_billing_review task - the one that tells accounting to
-- do the final billing review - was cancelled "Auto-resolved: resident discharged" the morning after
-- the discharge it was raised for (11 of 31 on live by 2026-12-16).
--
-- Change: resolve_alert_tasks() also skips task_type 'discharge_billing_review', like recurring_task
-- and walkthrough_item. The body is live's (md5 65787fcc0a253cc79e253ce641cfee30) plus that one line.
-- Grants, owner and search_path are unchanged. Already-cancelled tasks are NOT reopened.

create or replace function public.resolve_alert_tasks()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_closed integer := 0;
begin
  update public.task t
     set status           = 'cancelled',
         closed_at        = now(),
         review_note      = coalesce(
                              nullif(trim(a.resolved_notes), ''),
                              'Closed automatically: the system alert that raised this task was resolved.'),
         last_activity_at = now(),
         updated_at       = now()
    from public.system_alert a
   where a.task_id = t.id
     and a.resolved_at is not null
     and t.status not in ('approved', 'cancelled')
     and t.task_type is distinct from 'recurring_task'
     -- walkthrough tasks are cancelled by leadership only (walkthrough_task_cancel); a resolved alert row, which any signed-in login can write, must not do it
     and t.task_type is distinct from 'walkthrough_item'
     -- the discharge resolves the resident's alerts; the final billing review it raised must stay open until accounting closes it
     and t.task_type is distinct from 'discharge_billing_review';

  get diagnostics v_closed = row_count;
  return v_closed;
end;
$function$;

revoke all on function public.resolve_alert_tasks() from public, anon;
