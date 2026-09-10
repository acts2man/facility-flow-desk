-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table public.system_alert
  add column if not exists task_id uuid references public.task(id) on delete set null,
  add column if not exists notified_at timestamptz;

create unique index if not exists idx_system_alert_task_once
  on public.system_alert(task_id) where task_id is not null;

create index if not exists idx_system_alert_promotable
  on public.system_alert(alert_type) where resolved_at is null and task_id is null;
create index if not exists idx_system_alert_unnotified
  on public.system_alert(notified_at) where task_id is not null and notified_at is null and resolved_at is null;

alter table public.task drop constraint if exists task_source_check;
alter table public.task add constraint task_source_check
  check (source = any (array['manual'::text, 'auto'::text, 'timecard_reject'::text, 'system_alert'::text]));

notify pgrst, 'reload schema';

create or replace function public.resolve_alert_tasks()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $fix$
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
     and t.status not in ('approved', 'cancelled');

  get diagnostics v_closed = row_count;
  return v_closed;
end;
$fix$;

create or replace function public.promote_alerts_to_tasks(
  p_dry_run     boolean default true,
  p_alert_types text[] default array['ach_enrollment_gap', 'lost_timesheet_submission', 'pay_period_gap']
)
returns table (alert_id uuid, task_id uuid, assignee_email text, title text, action text)
language plpgsql
security definer
set search_path to 'public'
as $fix$
declare
  r           record;
  v_today     date := (now() at time zone 'America/Los_Angeles')::date;
  v_assignee  uuid;
  v_email     text;
  v_task      uuid;
  v_due       date;
  v_setup_txt text;
  v_ac        text;
  v_prio      text;
  v_acc       jsonb := '[]'::jsonb;
begin
  begin
    for r in
      select a.id, a.alert_type, a.severity, a.notify_roles, a.title, a.description,
             a.resident_id, a.facility_id
        from public.system_alert a
       where a.resolved_at is null
         and a.task_id is null
         and coalesce(a.alert_type, '') not like 'task\_%'
         and (p_alert_types is null or a.alert_type = any (p_alert_types))
         and coalesce(trim(a.title), '') <> ''
       order by a.triggered_at, a.id
    loop
      v_assignee := null; v_email := null;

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
        when 'ach_enrollment_gap' then
          'Payee added in the bank portal for this worker at this company, or a live check issued instead. Confirm which.'
        when 'lost_timesheet_submission' then
          'Timecard located or re-issued, and the submission accounted for.'
        when 'orphaned_timesheet_link' then
          'Timecard located or re-issued, and the submission accounted for.'
        when 'pay_period_gap' then
          'Missing pay period created, or confirmed not needed.'
        when 'pay_period_coverage_gap' then
          'Missing pay period created, or confirmed not needed.'
        else
          'Reviewed and resolved. Note what action was taken.'
      end;

      v_due := v_today;
      if r.alert_type = 'ach_enrollment_gap' then
        v_setup_txt := substring(coalesce(r.description, '') from 'by ([A-Z][a-z][a-z] [0-9]{1,2})');
        if v_setup_txt is not null then
          begin
            v_due := to_date(v_setup_txt || ' ' || extract(year from v_today)::text, 'Mon DD YYYY');
            if    v_due < v_today - 180 then v_due := (v_due + interval '1 year')::date;
            elsif v_due > v_today + 180 then v_due := (v_due - interval '1 year')::date;
            end if;
          exception when others then
            v_due := v_today;
          end;
        end if;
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
$fix$;

revoke all on function public.promote_alerts_to_tasks(boolean, text[]) from public;
revoke all on function public.resolve_alert_tasks() from public;
grant execute on function public.promote_alerts_to_tasks(boolean, text[]) to service_role;
grant execute on function public.resolve_alert_tasks() to service_role;

create extension if not exists pg_cron;

do $outer$
begin
  if exists (select 1 from cron.job where jobname = 'promote-alerts-to-tasks') then
    perform cron.unschedule('promote-alerts-to-tasks');
  end if;
  perform cron.schedule(
    'promote-alerts-to-tasks',
    '45 15 * * *',
    $job$ select public.promote_alerts_to_tasks(false); $job$
  );

  if exists (select 1 from cron.job where jobname = 'send-alert-task-emails') then
    perform cron.unschedule('send-alert-task-emails');
  end if;
  perform cron.schedule(
    'send-alert-task-emails',
    '50 15 * * *',
    $job$
    select net.http_post(
      url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/send-alert-task-emails',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || trim(both '<>' from
          (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key'))),
      body := jsonb_build_object(
        'cron_token', trim(both '<>' from
          (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token'))),
      timeout_milliseconds := 110000);
    $job$
  );
end
$outer$;

notify pgrst, 'reload schema';
