-- Morning task for each Administrator Overseer: "past-due time reports at your homes".
--
-- WHY: the office screenshots the /timesheets Past due tab every morning and sends it to each overseer on Teams. This does the same
-- thing from the database, once, at 7:00 AM Pacific on weekdays, as one task per overseer per day.
--
-- WHAT IT REUSES (nothing is copied):
--   * public.pay_period_outstanding_shifts(period, at)  (20261021021900) - the ONE database definition of "past due": a shift that has
--     ended, is not cancelled, has a caregiver, and has no timecard for that caregiver on that date. Not re-written here.
--   * public.overseer__my_homes()  (20261203040000) - the ONE definition of "her homes". It reads auth.uid(), and cron has no login, so
--     the generator attaches each overseer's id as the signed-in claim for the length of her turn (the same device
--     supabase/tests/overseer_portal/06_sweep_test.sql uses), calls the real function, and puts the previous claim back.
--   * public.recurring_task_platform_owner()  (20261117180100) - the "created by" seat, resolved by ROLE at run time. No name is stored.
--   * the birthday-report generator's shape (generate_birthday_report_tasks): SECURITY DEFINER, dry run by default, key by md5, partial
--     unique index, "skipped: already created".
--
-- WHO: every ACTIVE login that holds a home_overseer functional_assignment row (the same any-row test overseer_lock_applies() uses),
--   except a login with user_profile.exclude_from_task_assignment = true.
--
-- WHICH SHIFTS: pay periods that are open and have started, plus the period that covers today, at the overseer's homes
--   (schedule_assignment.facility_id in overseer__my_homes()).
--
-- ONE TASK PER OVERSEER PER DAY: task_type 'past_due_timesheets', source_entity_id = md5('past_due_timesheets:' || overseer_id || ':' ||
--   Pacific date)::uuid, partial unique index on (source_entity_id, assigned_to). A second run the same day creates nothing.
--
-- DUE DATE (owner decision 2026-12-05): the NEXT WORK DAY after the day the task is made. Monday-Thursday -> the next day, Friday -> Monday.
--   (Saturday / Sunday, which only a hand run can reach, -> Monday.) Weekday holidays are NOT skipped (the job only runs Monday-Friday).
--   One small function holds the rule: public.past_due_task_due_date(date).
--
-- WHEN NOBODY IS PAST DUE: nothing is created and her earlier open task of this type is closed (status 'cancelled', a task_event row).
-- WHEN SOMEONE IS: today's task is created and her earlier open tasks of this type are closed as replaced, so yesterday's stale list
--   never stacks under today's.
--
-- PRIVACY: caregiver names appear ONLY in task.description (visible to the task's own readers). The title, acceptance criteria and
--   task_event text are generic. NO system_alert is written: system_alert is readable by every signed-in login, and the 15:50 UTC
--   send-alert-task-emails digest emails any alert that carries a task_id. No email is sent from here. The description holds the
--   caregiver name, home, shift date and shift end and nothing else: no hours, no pay, no phone, no email address.
--
-- THE 15:00 UTC REMINDER SWEEP: supabase/functions/task-reminder-sweep reads EVERY open task (status pending / rework), with no task-type
--   filter, and emails the assignee "Due today: <title>" on the due date and "Overdue" every second day after it. A new task type would
--   therefore be emailed. The edge function is deployed by hand, so this file cannot change it; the same PR adds one skip to the repo copy
--   and docs/PAST_DUE_TIMESHEET_TASKS.md lists "deploy the sweep BEFORE turning the cron on" as a hard step.
--
-- WHEN: cron 'past-due-timesheet-tasks-daily', '0 14,15 * * 1-5' UTC, registered INACTIVE. The weekday rule lives in the cron
--   schedule (7 AM Pacific is the same weekday in UTC), so the function itself runs on any day it is called. 7:00 AM Pacific is 14:00 UTC in daylight
--   time and 15:00 UTC in standard time, so the job fires at both and the command runs the generator only in the hour that is 7 Pacific.
--   Turn on only with the owner's OK (after the sweep is deployed):
--     select cron.alter_job((select jobid from cron.job where jobname = 'past-due-timesheet-tasks-daily'), active := true);
--
-- DRY RUN (default true; no writes): select * from public.generate_past_due_timesheet_tasks();
--   p_now / p_date exist for dry runs only ("as of" a moment, for comparing against the screen); a real run always uses now().
--
-- GRANTS: revoked from PUBLIC, anon and authenticated. Only the owner (cron, MCP) runs it. It is SECURITY DEFINER and writes
--   task / task_event, so it is never callable from the browser.
-- ROLLBACK: supabase/rollbacks/20261204017000_rollback_past_due_timesheet_tasks.sql
-- PROOF: bash scripts/verify-past-due-timesheet-tasks-sql.sh (throwaway cluster), supabase/tests/past_due_timesheet_tasks/04_live_rollback_test.sql

-- ── 1. one task per overseer per day ────────────────────────────────────────
create unique index if not exists uq_task_past_due_timesheets_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'past_due_timesheets';

-- ── 1b. the due date: the next work day ─────────────────────────────────────
-- Monday-Thursday -> the next day; Friday -> Monday; Saturday -> Monday (+2); Sunday -> Monday (+1). Holidays are not skipped.
create or replace function public.past_due_task_due_date(p_date date)
returns date
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_date + case extract(dow from p_date)::int
                    when 5 then 3   -- Friday -> Monday
                    when 6 then 2   -- Saturday -> Monday
                    else 1          -- Sunday -> Monday, Monday..Thursday -> next day
                  end
$$;

revoke all on function public.past_due_task_due_date(date) from public, anon, authenticated;

-- ── 2. the generator ────────────────────────────────────────────────────────
create or replace function public.generate_past_due_timesheet_tasks(
  p_dry_run boolean     default true,
  p_date    date        default null,
  p_now     timestamptz default null
)
returns table (
  action               text,
  assignee_email       text,
  home_number          text,
  schedule_assignment_id uuid,
  caregiver_name       text,
  service_date         date,
  shift_end            timestamptz,
  task_id              uuid
)
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
#variable_conflict use_column
declare
  v_tz         constant text := 'America/Los_Angeles';
  v_title_base constant text := 'Past-due time reports at your homes';
  v_now        timestamptz;
  v_today      date;
  v_by         uuid;
  v_periods    uuid[];
  v_prev_claims text;
  v_prev_sub   text;
  v_homes      uuid[];
  v_rows       jsonb;
  v_n          int;
  v_home_n     int;
  v_key        uuid;
  v_title      text;
  v_desc       text;
  v_last_home  text;
  v_lines      int;
  v_task       uuid;
  v_open       uuid;
  v_why        text;
  v_any        boolean := false;
  r            record;
  s            record;
  c            record;
begin
  if (p_date is not null or p_now is not null) and not p_dry_run then
    raise exception 'p_date and p_now are for dry runs only; a real run always uses now().' using errcode = '22023';
  end if;

  v_now   := coalesce(p_now, now());
  v_today := coalesce(p_date, (v_now at time zone v_tz)::date);

  if not p_dry_run then
    perform pg_advisory_xact_lock(hashtext('past_due_timesheet_tasks'));
  end if;

  v_by := public.recurring_task_platform_owner();

  -- The current pay period plus any earlier period still open.
  select coalesce(array_agg(pp.id order by pp.period_start), '{}')
    into v_periods
    from public.pay_period pp
   where (pp.status = 'open' and pp.period_start <= v_today)
      or (v_today between pp.period_start and pp.period_end);

  -- The signed-in claim cron does not have. Put back whatever was there when done.
  v_prev_claims := current_setting('request.jwt.claims', true);
  v_prev_sub    := current_setting('request.jwt.claim.sub', true);

  for r in
    select up.id, lower(up.email) as email
      from public.user_profile up
     where coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and exists (select 1
                     from public.functional_assignment fa
                    where lower(fa.user_email) = lower(up.email)
                      and public.normalize_role(fa.assigned_role) = 'home_overseer')
     order by lower(up.email), up.id
  loop
    v_any := true;

    perform set_config('request.jwt.claims',
                       json_build_object('sub', r.id, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', r.id::text, true);
    v_homes := array(select public.overseer__my_homes());

    -- Her past-due shifts, in screen order: home number, then date, then shift end.
    select coalesce(jsonb_agg(jsonb_build_object(
                      'sa',   x.schedule_assignment_id,
                      'sdate', x.service_date,
                      'send', x.shift_end,
                      'cname', x.caregiver_name,
                      'hn',   x.home_number,
                      'hlabel', x.home_label) order by x.hn_num nulls last, x.home_number, x.service_date, x.shift_end, x.caregiver_name),
                    '[]'::jsonb)
      into v_rows
      from (
        select o.schedule_assignment_id, o.service_date, o.shift_end, o.caregiver_name,
               f.home_number,
               case when f.home_number ~ '^\d+$' then f.home_number::int end as hn_num,
               coalesce('#' || nullif(btrim(f.home_number), '') || ' ', '')
                 || coalesce(nullif(btrim(f.display_name), ''), nullif(btrim(regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '')), ''), 'Home') as home_label
          from unnest(v_periods) as p(pid)
         cross join lateral public.pay_period_outstanding_shifts(p.pid, v_now) o
          join public.facility f on f.id = o.facility_id
         where o.facility_id = any (v_homes)
      ) x;

    v_n   := jsonb_array_length(v_rows);
    v_key := md5('past_due_timesheets:' || r.id::text || ':' || v_today::text)::uuid;

    -- Her earlier open tasks of this type. Nobody past due: every one closes. Someone past due: all but today's.
    for c in
      select t.id, t.status
        from public.task t
       where t.task_type = 'past_due_timesheets'
         and t.assigned_to = r.id
         and t.status in ('pending', 'rework', 'submitted')
         and (v_n = 0 or t.source_entity_id is distinct from v_key)
       order by t.created_at, t.id
    loop
      v_why := case when v_n = 0 then 'Nothing is past due at your homes any more.'
                    else 'Replaced by today''s list.' end;
      if p_dry_run then
        return query select 'would close earlier task'::text, r.email, null::text, null::uuid, null::text,
                            null::date, null::timestamptz, c.id;
      else
        update public.task t
           set status           = 'cancelled',
               closed_at        = coalesce(t.closed_at, now()),
               review_note      = v_why,
               last_activity_at = now()
         where t.id = c.id
           and t.status in ('pending', 'rework', 'submitted');
        if found then
          insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
          values (c.id, 'superseded', c.status, 'cancelled', null, v_why);
          return query select 'closed earlier task'::text, r.email, null::text, null::uuid, null::text,
                              null::date, null::timestamptz, c.id;
        end if;
      end if;
    end loop;

    if v_n = 0 then
      return query select 'nothing past due: no task'::text, r.email, null::text, null::uuid, null::text,
                          null::date, null::timestamptz, null::uuid;
      continue;
    end if;

    select count(distinct e.value ->> 'hn')::int into v_home_n from jsonb_array_elements(v_rows) as e(value);
    v_title := v_title_base || ' (' || v_n || ')';

    -- Description: names live here and nowhere else.
    v_desc := 'These shifts have ended and the caregiver has not turned in a time report yet. '
              || 'Please follow up with each one. If a caregiver says the link never arrived, tell the office.' || E'\n';
    v_last_home := null;
    v_lines := 0;
    for s in
      select (e.value ->> 'hlabel') as hlabel,
             (e.value ->> 'cname')  as cname,
             (e.value ->> 'sdate')::date as sdate,
             (e.value ->> 'send')::timestamptz as send
        from jsonb_array_elements(v_rows) with ordinality as e(value, ord)
       order by e.ord
    loop
      v_lines := v_lines + 1;
      exit when v_lines > 60;
      if v_last_home is distinct from s.hlabel then
        v_desc := v_desc || E'\n' || s.hlabel || E'\n';
        v_last_home := s.hlabel;
      end if;
      v_desc := v_desc || s.cname || ': shift on ' || to_char(s.sdate, 'FMDy FMMon FMDD')
                || ', ended ' || to_char(s.send at time zone v_tz, 'FMDy FMMon FMDD, FMHH12:MI AM') || E'\n';
    end loop;
    if v_n > 60 then
      v_desc := v_desc || E'\n' || 'and ' || (v_n - 60) || ' more. Ask the office for the full list.' || E'\n';
    end if;

    -- Is today's task already there?
    select t.id into v_open
      from public.task t
     where t.task_type = 'past_due_timesheets' and t.source_entity_id = v_key and t.assigned_to = r.id;

    if v_open is not null then
      v_task := v_open;
      v_why := 'skipped: already created';
    elsif p_dry_run then
      v_task := null;
      v_why := 'would create';
    else
      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               last_activity_at)
      values (v_title, v_desc,
              'Each caregiver listed has turned in a time report, or you have told the office why one is not owed.',
              public.past_due_task_due_date(v_today), 'normal', 'auto', 'past_due_timesheets',
              r.id, v_by, null, 'pending', 'past_due_timesheets', v_key, now())
      on conflict do nothing
      returning id into v_task;

      if v_task is null then
        v_why := 'skipped: already created';
      else
        insert into public.task_event (task_id, event, to_status, actor_id, detail)
        values (v_task, 'created', 'pending', null,
                'Created automatically: ' || v_n || ' past-due time report' || case when v_n = 1 then '' else 's' end
                || ' at ' || v_home_n || ' home' || case when v_home_n = 1 then '' else 's' end || '.');
        v_why := 'created';
      end if;
    end if;

    for s in
      select (e.value ->> 'sa')::uuid as sa, (e.value ->> 'hn') as hn, (e.value ->> 'cname') as cname,
             (e.value ->> 'sdate')::date as sdate, (e.value ->> 'send')::timestamptz as send
        from jsonb_array_elements(v_rows) with ordinality as e(value, ord)
       order by e.ord
    loop
      return query select v_why, r.email, s.hn, s.sa, s.cname, s.sdate, s.send, v_task;
    end loop;
  end loop;

  -- Put the caller's claim back exactly as it was.
  perform set_config('request.jwt.claims', coalesce(v_prev_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_prev_sub, ''), true);

  if not v_any then
    return query select 'no overseers found'::text, null::text, null::text, null::uuid, null::text,
                        null::date, null::timestamptz, null::uuid;
  end if;
end;
$function$;

revoke all on function public.generate_past_due_timesheet_tasks(boolean, date, timestamptz) from public, anon, authenticated;

-- ── 3. the daily job, registered INACTIVE ───────────────────────────────────
-- 14:00 and 15:00 UTC, Mon-Fri; the WHERE keeps only the one that is 7 AM Pacific, so daylight saving needs no edit.
-- Left alone when the job already exists, so re-applying this file never switches off a job the owner turned on.
do $$
declare
  v_jobid bigint;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed here - past-due-timesheet-tasks-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'past-due-timesheet-tasks-daily') then
    return;
  end if;
  v_jobid := cron.schedule(
    'past-due-timesheet-tasks-daily', '0 14,15 * * 1-5',
    $cmd$select public.generate_past_due_timesheet_tasks(false) where extract(hour from (now() at time zone 'America/Los_Angeles')) = 7;$cmd$);
  perform cron.alter_job(v_jobid, active := false);
end $$;
