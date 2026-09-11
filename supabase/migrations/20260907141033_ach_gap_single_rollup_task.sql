-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- 1) One rollup task for all open ACH enrollment gaps
create or replace function public.sync_ach_setup_rollup_task()
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_today    date := (now() at time zone 'America/Los_Angeles')::date;
  v_count    int  := 0;
  v_task     uuid;
  v_assignee uuid;
  v_due      date;
  v_desc     text;
  v_title    text;
begin
  select count(*) into v_count
    from public.system_alert a
   where a.alert_type = 'ach_enrollment_gap'
     and a.resolved_at is null;

  select t.id into v_task
    from public.task t
   where t.task_type = 'ach_enrollment_gap_rollup'
     and t.status not in ('approved', 'cancelled')
   order by t.created_at desc
   limit 1;

  if v_count = 0 then
    if v_task is not null then
      update public.task
         set status           = 'cancelled',
             closed_at        = now(),
             review_note      = 'Every ACH payee is set up. Closed automatically.',
             last_activity_at = now(),
             updated_at       = now()
       where id = v_task;
    end if;
    return null;
  end if;

  -- earliest bank cutoff across all open gaps
  begin
    select min(dt) into v_due
      from (
        select case
                 when s is null then v_today
                 when to_date(s || ' ' || extract(year from v_today)::text, 'Mon DD YYYY') < v_today - 180
                   then (to_date(s || ' ' || extract(year from v_today)::text, 'Mon DD YYYY') + interval '1 year')::date
                 when to_date(s || ' ' || extract(year from v_today)::text, 'Mon DD YYYY') > v_today + 180
                   then (to_date(s || ' ' || extract(year from v_today)::text, 'Mon DD YYYY') - interval '1 year')::date
                 else to_date(s || ' ' || extract(year from v_today)::text, 'Mon DD YYYY')
               end as dt
          from (
            select substring(coalesce(a.description, '') from 'by ([A-Z][a-z][a-z] [0-9]{1,2})') as s
              from public.system_alert a
             where a.alert_type = 'ach_enrollment_gap'
               and a.resolved_at is null
          ) q
      ) z;
  exception when others then
    v_due := v_today;
  end;
  v_due := coalesce(v_due, v_today);

  v_title := v_count::text
             || case when v_count = 1 then ' ACH payee needs' else ' ACH payees need' end
             || ' to be set up';

  select 'Open ACH Setups in the sidebar to work this list — submit each payee at the bank, then mark them Submitted and Approved there.'
         || E'\n\n'
         || string_agg('- ' || a.title, E'\n' order by a.triggered_at nulls last, a.title)
    into v_desc
    from public.system_alert a
   where a.alert_type = 'ach_enrollment_gap'
     and a.resolved_at is null;

  if v_task is not null then
    update public.task
       set title            = v_title,
           description      = v_desc,
           due_date         = v_due,
           last_activity_at = now(),
           updated_at       = now()
     where id = v_task;
    return v_task;
  end if;

  select up.id into v_assignee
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

  if v_assignee is null then
    return null;
  end if;

  insert into public.task (
    title, description, acceptance_criteria, due_date, priority,
    source, source_entity_type, task_type, assigned_to, status, last_activity_at)
  values (
    v_title, v_desc,
    'Every payee on the ACH Setups list is submitted and approved at the bank, or a live check was issued instead.',
    v_due, 'high',
    'auto', 'ach_setup_rollup', 'ach_enrollment_gap_rollup', v_assignee, 'pending', now())
  returning id into v_task;

  return v_task;
end;
$function$;

-- 2) Stop promoting ACH gaps into one task per worker
create or replace function public.promote_alerts_to_tasks(p_dry_run boolean DEFAULT true, p_alert_types text[] DEFAULT ARRAY['lost_timesheet_submission'::text, 'pay_period_gap'::text])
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
             a.resident_id, a.facility_id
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

-- 3) Keep the rollup live when a payee is submitted/approved
create or replace function public.tg_sync_ach_rollup()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  begin
    perform public.sync_ach_setup_rollup_task();
  exception when others then
    raise warning 'tg_sync_ach_rollup failed: %', sqlerrm;
  end;
  return null;
end;
$function$;

drop trigger if exists ztrg_ach_enrollment_rollup on public.staff_llc_ach_enrollment;
create trigger ztrg_ach_enrollment_rollup
after insert or update or delete on public.staff_llc_ach_enrollment
for each statement execute function public.tg_sync_ach_rollup();

NOTIFY pgrst, 'reload schema';
