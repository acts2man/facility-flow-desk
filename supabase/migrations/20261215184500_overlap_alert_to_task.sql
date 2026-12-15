-- Overlap alert becomes a task (follow-up to PR #1497, the invoice overlap guard).
--
-- WHY: invoice_overlap_alert_raise (migration 20261215174500) writes an 'invoice_period_overlap' system_alert when the
-- guard refuses to create an invoice. On the usage-based path the profile's next_invoice_date then does NOT advance, so
-- later months are not billed until accounting acts. The alert was in-app only and never became a task, so a skipped
-- month could sit unseen (independent review of #1497, 2026-12-15).
--
-- WHAT: public.promote_alerts_to_tasks (run daily by cron 37 as promote_alerts_to_tasks(false) with its DEFAULT list)
-- gains 'invoice_period_overlap' in that default list and one acceptance line for it. Its body is otherwise the live
-- body byte for byte (md5(prosrc) 75b9a7865a62943dc5edc9fab71c48af on 2026-12-15, the same as 20261016230728).
-- The alert goes to notify_roles = {accounting_manager}, so the task goes to the first active accounting manager
-- (existing role path; executive_director fallback when none). Due today, priority normal (the alert is 'warning').
-- One task per alert (the alert's task_id is set); the alert itself is idempotent per profile + period.
--
-- NOT CHANGED: invoice_overlap_alert_raise, every generator, resolve_alert_tasks, cron 37, grants (EXECUTE stays with
-- postgres and service_role only; the revoke below is a no-op kept for the definer-grant lint).
-- Live check before writing this: 0 'invoice_period_overlap' alerts exist, so the next cron run creates no task.

create or replace function public.promote_alerts_to_tasks(p_dry_run boolean DEFAULT true, p_alert_types text[] DEFAULT ARRAY['lost_timesheet_submission'::text, 'pay_period_gap'::text, 'cpr_renewal_30'::text, 'cpr_renewal_15'::text, 'cpr_renewal_7'::text, 'cpr_renewal_expired'::text, 'invoice_period_overlap'::text])
 RETURNS TABLE(alert_id uuid, task_id uuid, assignee_email text, title text, action text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r           record;
  v_today     date := (now() at time zone 'America/Los_Angeles')::date;
  v_assignee  uuid;
  v_email     text;
  v_task      uuid;
  v_due       date;
  v_ac        text;
  v_prio      text;
  v_acc       jsonb := '[]'::jsonb;
begin
  begin
    for r in
      select a.id, a.alert_type, a.severity, a.notify_roles, a.title, a.description,
             a.resident_id, a.facility_id, a.assigned_to_user_id, a.source_entity_id
        from public.system_alert a
       where a.resolved_at is null
         and a.task_id is null
         and coalesce(a.alert_type, '') not like 'task\_%'
         and a.alert_type is distinct from 'ach_enrollment_gap'
         and (p_alert_types is null or a.alert_type = any (p_alert_types))
         and coalesce(trim(a.title), '') <> ''
       order by a.triggered_at, a.id
    loop
      v_assignee := null; v_email := null;

      -- An alert addressed to ONE login (assigned_to_user_id) becomes that
      -- login's task, if it is active. Today only sync_cpr_renewal_alerts()
      -- writes such alerts into the promoted types; the two original types
      -- never set assigned_to_user_id, so they take the role path below
      -- exactly as before.
      if r.assigned_to_user_id is not null then
        select up.id, up.email
          into v_assignee, v_email
          from public.user_profile up
         where up.id::text = r.assigned_to_user_id
           and coalesce(up.is_active, false);
      end if;

      if v_assignee is null then
      select up.id, up.email
        into v_assignee, v_email
        from public.functional_assignment fa
        join public.user_profile up on lower(up.email) = lower(fa.user_email)
       where fa.assigned_role = any (coalesce(r.notify_roles, array[]::text[]))
         and coalesce(up.is_active, false)
         and (
           not exists (
             select 1 from public.functional_assignment fa2
              where lower(fa2.user_email) = lower(up.email)
                and lower(fa2.assigned_role) in ('app_manager', 'it_department'))
           or exists (
             select 1 from unnest(coalesce(r.notify_roles, array[]::text[])) x
              where lower(x) in ('app_manager', 'it_department'))
         )
       order by array_position(r.notify_roles, fa.assigned_role),
                up.created_at, lower(up.email)
       limit 1;
      end if;

      if v_assignee is null then
        select up.id, up.email
          into v_assignee, v_email
          from public.functional_assignment fa
          join public.user_profile up on lower(up.email) = lower(fa.user_email)
         where lower(fa.assigned_role) = 'executive_director'
           and coalesce(up.is_active, false)
           and not exists (
             select 1 from public.functional_assignment fa2
              where lower(fa2.user_email) = lower(up.email)
                and lower(fa2.assigned_role) in ('app_manager', 'it_department'))
         order by up.created_at, lower(up.email)
         limit 1;
      end if;

      if v_assignee is null then
        v_acc := v_acc || jsonb_build_object(
          'alert_id', r.id, 'task_id', null, 'assignee_email', null,
          'title', r.title, 'action', 'skipped: no assignee');
        continue;
      end if;

      v_ac := case r.alert_type
        when 'lost_timesheet_submission' then
          'Timecard located or re-issued, and the submission accounted for.'
        when 'orphaned_timesheet_link' then
          'Timecard located or re-issued, and the submission accounted for.'
        when 'pay_period_gap' then
          'Missing pay period created, or confirmed not needed.'
        when 'pay_period_coverage_gap' then
          'Missing pay period created, or confirmed not needed.'
        when 'cpr_renewal_30' then
          'New CPR/First Aid card uploaded with its renewal date entered.'
        when 'cpr_renewal_15' then
          'New CPR/First Aid card uploaded with its renewal date entered.'
        when 'cpr_renewal_7' then
          'New CPR/First Aid card uploaded with its renewal date entered.'
        when 'cpr_renewal_expired' then
          'New CPR/First Aid card uploaded with its renewal date entered.'
        when 'invoice_period_overlap' then
          'Decided which invoice stands for the period in the alert, and corrected the invoices and the profile''s next invoice date so the month is billed exactly once.'
        else
          'Reviewed and resolved. Note what action was taken.'
      end;

      v_due := v_today;
      -- CPR/First Aid 30/15/7-day reminders are due on the renewal date itself
      -- (the card's expiration_date); the expired reminder is due today.
      if r.alert_type in ('cpr_renewal_30', 'cpr_renewal_15', 'cpr_renewal_7') then
        v_due := coalesce(
          (select f.expiration_date from public.care_home_file f
            where f.id::text = r.source_entity_id),
          v_today);
      end if;
      v_prio := case when r.severity = 'critical' then 'high' else 'normal' end;

      insert into public.task (
        title, description, acceptance_criteria, due_date, priority,
        source, source_entity_type, source_entity_id,
        task_type, assigned_to, status,
        resident_id, facility_id, last_activity_at)
      values (
        r.title, r.description, v_ac, v_due, v_prio,
        'system_alert', 'system_alert', r.id,
        r.alert_type, v_assignee, 'pending',
        r.resident_id, r.facility_id, now())
      returning id into v_task;

      update public.system_alert
         set task_id = v_task, updated_at = now()
       where id = r.id;

      v_acc := v_acc || jsonb_build_object(
        'alert_id', r.id, 'task_id', v_task, 'assignee_email', v_email,
        'title', r.title, 'action', case when p_dry_run then 'would create' else 'created' end);
    end loop;

    perform public.resolve_alert_tasks();
    perform public.sync_ach_setup_rollup_task();

    if p_dry_run then
      raise exception using errcode = 'ALRT1', message = 'dry_run_rollback';
    end if;
  exception
    when sqlstate 'ALRT1' then
      null;
  end;

  return query
    select (x->>'alert_id')::uuid, (x->>'task_id')::uuid,
           x->>'assignee_email', x->>'title', x->>'action'
      from jsonb_array_elements(v_acc) x;
end;
$function$;


revoke all on function public.promote_alerts_to_tasks(boolean, text[]) from public, anon;

notify pgrst, 'reload schema';
