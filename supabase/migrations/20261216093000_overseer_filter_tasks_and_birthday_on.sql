-- Administrator Overseer: monthly filter-change task per home, and the weekly birthday heads-up switched on.
--
-- OWNER RULE (Troy, 2026-12-16):
--   * On the first business day of every month, every Administrator Overseer gets ONE task per home she is assigned
--     to: replace the filters in that home.
--   * The weekly birthday heads-up task (built in 20261204018000, cron 'birthday-heads-up-daily' registered INACTIVE)
--     is supposed to reach the overseers every week. This file switches that job ON. Nothing in its generator changes.
--
-- FILTER TASKS - REUSE, NOT A COPY:
--   * "First business day" = public.recurring_task_occurs_on('monthly_first_work_day', ...), the recurring-task rule
--     (work day = Mon-Fri not in public.holidays, so January 2027 lands on Monday Jan 4).
--   * Her homes = public.overseer__duty_homes(user), the list the duty engine and the birthday heads-up use: TODAY's
--     assignment only (overseer__current_homes), never a home kept for the 7-day grace after she was moved off it.
--   * Homes: active, facility_type 'main', numeric home number, not home 5 (the test home). Same set the overseer
--     duty engine works on.
--   * Due two work days after it is created (add_work_days). The owner named no due day; change it in one place below.
--   * task_type 'overseer_filter_change', facility_id = the home, reviewer = the assignee (Mark done closes it), priority
--     normal, source 'auto'. Key source_entity_id = md5('overseer_filter_change:' || month || ':' || home)::uuid, unique per
--     (key, assignee): a re-run creates nothing; two overseers sharing a home each get their own copy.
--   * Skips: inactive logins, logins with exclude_from_task_assignment (the test login), overseers with no homes.
--   * Writes ONLY task rows. No system_alert, no task_event, no e-mail from this file. task-reminder-sweep (hand-deployed,
--     no task-type filter) will remind the assignee about an open one like any other task.
--
-- CRON: 'overseer-filter-tasks-daily' runs weekdays at 15:24 UTC (07:24 PST / 08:24 PDT) and acts only on the first
-- business day (Pacific). Registered ACTIVE on the owner's request. Re-applying never re-creates or re-switches it.
-- Turn it off: select cron.alter_job((select jobid from cron.job where jobname = 'overseer-filter-tasks-daily'), active := false);
--
-- ROLLBACK: supabase/rollbacks/20261216093000_rollback_overseer_filter_tasks_and_birthday_on.sql

create unique index if not exists uq_task_overseer_filter_change_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'overseer_filter_change';

create or replace function public.generate_overseer_filter_tasks(
  p_dry_run boolean default true,
  p_date    date    default null
)
returns table (
  action         text,
  assignee_email text,
  home_number    text,
  title          text,
  due_date       date
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today  constant date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_months constant text[] := array['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
                                    'September', 'October', 'November', 'December'];
  v_ac     constant text := 'The filters in this home are replaced and the old ones thrown away.';
  v_due    date;
  v_month  text;
  v_by     uuid;
  v_key    uuid;
  v_title  text;
  v_task   uuid;
  v_n      integer := 0;
  v_homes  integer;
  r        record;
  h        record;
begin
  if not public.recurring_task_occurs_on('monthly_first_work_day', null, null, v_today, null) then
    return query select 'not a trigger day (runs on the first business day of the month, Pacific)'::text,
                        null::text, null::text, null::text, null::date;
    return;
  end if;

  v_due   := public.add_work_days(v_today, 2);
  v_month := to_char(v_today, 'YYYY-MM');

  -- Attribution only: the earliest active app_manager, found by ROLE (same lookup as the birthday tasks).
  select up.id into v_by
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where fa.assigned_role = 'app_manager' and coalesce(up.is_active, false)
   order by up.created_at
   limit 1;

  for r in
    select distinct on (up.id)
           up.id,
           lower(up.email) as email,
           coalesce(up.exclude_from_task_assignment, false) as excluded
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and public.normalize_role(fa.assigned_role) = 'home_overseer'
     order by up.id
  loop
    v_n := v_n + 1;

    if r.excluded then
      return query select 'skipped: excluded from task assignment'::text, r.email, null::text, null::text, null::date;
      continue;
    end if;

    v_homes := 0;
    for h in
      select d.facility_id, d.home_number, d.home_name
        from public.overseer__duty_homes(r.id) d
        join public.facility f on f.id = d.facility_id
       where f.status = 'active'
         and f.facility_type = 'main'
         and d.home_number ~ '^\d+$'
         and d.home_number <> '5'
       order by d.home_number::int
    loop
      v_homes := v_homes + 1;
      v_key   := md5('overseer_filter_change:' || v_month || ':' || h.facility_id::text)::uuid;
      v_title := 'Replace the filters - Home #' || h.home_number;

      if exists (select 1 from public.task t
                  where t.task_type = 'overseer_filter_change'
                    and t.source_entity_id = v_key
                    and t.assigned_to = r.id) then
        return query select 'skipped: already created'::text, r.email, h.home_number, v_title, v_due;
        continue;
      end if;

      if p_dry_run then
        return query select 'would create'::text, r.email, h.home_number, v_title, v_due;
        continue;
      end if;

      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               facility_id, last_activity_at)
      values (v_title,
              'Monthly filter change for ' || v_months[extract(month from v_today)::int] || ' at Home #'
                || h.home_number || coalesce(' (' || nullif(h.home_name, '') || ')', '')
                || '. Replace every filter in the home.',
              v_ac, v_due, 'normal', 'auto', 'overseer_filter_change',
              r.id, v_by, r.id, 'pending', 'overseer_filter_change', v_key,
              h.facility_id, now())
      on conflict do nothing
      returning id into v_task;

      if v_task is null then
        return query select 'skipped: already created'::text, r.email, h.home_number, v_title, v_due;
      else
        return query select 'created'::text, r.email, h.home_number, v_title, v_due;
      end if;
      v_task := null;
    end loop;

    if v_homes = 0 then
      return query select 'skipped: no homes assigned'::text, r.email, null::text, null::text, null::date;
    end if;
  end loop;

  if v_n = 0 then
    return query select 'no overseers found'::text, null::text, null::text, null::text, null::date;
  end if;
end;
$$;

revoke all on function public.generate_overseer_filter_tasks(boolean, date) from public, anon, authenticated;

-- The daily job (acts only on the first business day). Created once; a re-run never touches an existing job.
do $$
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here - overseer-filter-tasks-daily not scheduled';
    return;
  end if;
  if not exists (select 1 from cron.job where jobname = 'overseer-filter-tasks-daily') then
    perform cron.schedule('overseer-filter-tasks-daily', '24 15 * * 1-5',
                          'select public.generate_overseer_filter_tasks(false);');
  end if;
end $$;

-- Switch the weekly birthday heads-up ON (owner request 2026-12-16). Its generator is unchanged.
do $$
begin
  if to_regclass('cron.job') is null then
    return;
  end if;
  perform cron.alter_job(j.jobid, active := true)
     from cron.job j
    where j.jobname = 'birthday-heads-up-daily';
end $$;
