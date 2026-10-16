-- Weekly Birthday Report (/reports/birthdays) + the Monday "send it" task.
--
-- READ-ONLY report. Nothing here writes resident, assignment, facility or llc.
--
-- 1. public.can_view_birthday_report() — the gate. PRIMARY functional role
--    (functional_assignment.assigned_role, normalized by normalize_role so the
--    legacy 'care_home_director' counts as 'home_director'; active profile) in:
--      resident_services_coordinator, accounting_manager, office_manager,
--      executive_director, app_manager, compliance_manager ("Team Lead"),
--      home_director (care home director).
--    additional_roles, tab_access and platform 'admin' do NOT widen it.
--    Client twin: BIRTHDAY_REPORT_ROLES / canViewBirthdayReport() in
--    src/lib/permissions.js; weeklyBirthdays.test.js checks the lists match.
--
-- 2. public.birthday_in_week(dob, week_start) — pure helper. The date inside
--    week_start .. week_start+6 on which the birthday is observed, else NULL.
--    Each day of the week is checked with ITS OWN year, so a week crossing
--    Dec 31 (e.g. Mon Dec 28 – Sun Jan 3) finds Jan 1 birthdays in the new
--    year and Dec 30 birthdays in the old one. A Feb 29 birthday is observed
--    on Feb 28 in a non-leap year (and on Feb 29 in a leap year).
--
-- 3. public.weekly_birthday_rows(week_start) — the report rows. Internal: no
--    grant to anon/authenticated; only get_weekly_birthdays() calls it.
--      Residents: status = 'active', not soft-deleted, NOT bed lease
--        (resident.placement_type = 'bed_lease' is excluded).
--      Placement: active Assignment -> Bed -> Room -> Facility -> facility.llc_id
--        (never resident.assigned_facility_id / resident.llc_id).
--      Homes: facility.status = 'active' and facility_type <> 'bed_lease'.
--        Residents in a bed-lease home are excluded too.
--      Residents on hold (resident_hold_event) stay active with an active
--        assignment, so they are listed under their home on purpose.
--      LLCs: only LLCs with at least one such active home. An LLC with no
--        birthdays that week returns ONE row with resident_name / birthday NULL
--        so the page can still show its block ("No birthdays this week.").
--      Columns are deliberately minimal: no room, no birth year, no resident id.
--      home_name is returned only for a home with no home_number.
--
-- 4. public.get_weekly_birthdays(week_start) — the ONLY entry point the page
--    calls. Refuses (42501) anyone the gate refuses; week_start must be a Monday.
--
-- 5. public.generate_birthday_report_tasks(p_dry_run default true, p_date) —
--    runs daily from cron, acts only on a MONDAY (Pacific). Creates one task
--    per assignee titled "Send weekly birthday list to care homes", due that
--    FRIDAY, covering the FOLLOWING Monday–Sunday (Mon Oct 19 run -> due
--    Fri Oct 23 -> week Oct 26 – Nov 1). One task per person, keyed
--    (week, assignee) by a unique index, so a re-run never duplicates.
--    Assignees:
--      • every active login whose PRIMARY functional role is in app_config
--        'birthday_report_task_roles' (default
--        'resident_services_coordinator,compliance_manager'), skipping
--        user_profile.exclude_from_task_assignment; plus
--      • every active login whose email is in app_config
--        'birthday_report_extra_assignees' (comma-separated; EMPTY today) —
--        the place to add administrator overseers later, no code change.
--    Each task also gets a system_alert (action_url /tasks?task=<id>) so the
--    15:50 UTC send-alert-task-emails digest emails it the same morning, and
--    task-reminder-sweep reminds before/at/after the Friday due date.
--    The task card links to /reports/birthdays?week=<Monday> (Tasks.jsx derives
--    the Monday from the task's due date: due Friday + 3 days).

-- ── 1. gate ──────────────────────────────────────────────────────────────────
create or replace function public.can_view_birthday_report()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and public.normalize_role(fa.assigned_role) = any (array[
        'resident_services_coordinator', 'accounting_manager', 'office_manager',
        'executive_director', 'app_manager', 'compliance_manager', 'home_director'
      ])
  );
$$;

revoke all on function public.can_view_birthday_report() from public, anon;
grant execute on function public.can_view_birthday_report() to authenticated;

-- ── 2. birthday helper ───────────────────────────────────────────────────────
create or replace function public.birthday_in_week(p_dob date, p_week_start date)
returns date
language sql
immutable
set search_path = public, pg_temp
as $$
  select d.day
  from (
    select (p_week_start + g)::date as day
    from generate_series(0, 6) as g
  ) d
  where p_dob is not null
    and p_week_start is not null
    and (
      (extract(month from d.day) = extract(month from p_dob)
        and extract(day from d.day) = extract(day from p_dob))
      or (
        -- Feb 29 birthday in a non-leap year -> observed Feb 28.
        extract(month from p_dob) = 2 and extract(day from p_dob) = 29
        and extract(month from d.day) = 2 and extract(day from d.day) = 28
        and not (
          extract(year from d.day)::int % 4 = 0
          and (extract(year from d.day)::int % 100 <> 0 or extract(year from d.day)::int % 400 = 0)
        )
      )
    )
  order by d.day
  limit 1;
$$;

revoke all on function public.birthday_in_week(date, date) from public, anon;
grant execute on function public.birthday_in_week(date, date) to authenticated;

-- ── 3. report rows (internal) ────────────────────────────────────────────────
create or replace function public.weekly_birthday_rows(p_week_start date)
returns table (
  llc_id        text,
  llc_name      text,
  llc_dba_name  text,
  home_number   text,
  home_name     text,
  resident_name text,
  birthday      date,
  turning       integer
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with homes as (
    select f.id, f.llc_id, nullif(btrim(f.home_number), '') as home_number, f.name
    from public.facility f
    where f.status = 'active'
      and coalesce(f.facility_type, 'main') <> 'bed_lease'
      and f.llc_id is not null
  ),
  llcs as (
    select l.llc_id, l.name as llc_name, nullif(btrim(l.dba_name), '') as llc_dba_name
    from public.llc l
    where exists (select 1 from homes h where h.llc_id = l.llc_id)
  ),
  placed as (
    select distinct on (r.id)
      r.id,
      btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')) as resident_name,
      r.date_of_birth,
      h.llc_id,
      h.home_number,
      h.name as home_name
    from public.resident r
    join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed b        on b.id = a.bed_id
    join public.room rm      on rm.id = b.room_id
    join homes h             on h.id = rm.facility_id
    where r.status = 'active'
      and coalesce(r.is_soft_deleted, false) = false
      and r.placement_type is distinct from 'bed_lease'
    order by r.id, a.start_date desc nulls last
  ),
  bd as (
    select p.*, public.birthday_in_week(p.date_of_birth, p_week_start) as birthday
    from placed p
  )
  select
    l.llc_id,
    l.llc_name,
    l.llc_dba_name,
    bd.home_number,
    case when bd.home_number is null then bd.home_name end as home_name,
    bd.resident_name,
    bd.birthday,
    (extract(year from bd.birthday) - extract(year from bd.date_of_birth))::int as turning
  from llcs l
  left join bd on bd.llc_id = l.llc_id and bd.birthday is not null
  order by
    l.llc_name,
    (bd.home_number is null),
    case when bd.home_number ~ '^\d+$' then bd.home_number::int end nulls last,
    bd.home_number,
    bd.home_name,
    bd.birthday,
    bd.resident_name;
$$;

revoke all on function public.weekly_birthday_rows(date) from public, anon, authenticated;

-- ── 4. entry point ───────────────────────────────────────────────────────────
create or replace function public.get_weekly_birthdays(p_week_start date)
returns table (
  llc_id        text,
  llc_name      text,
  llc_dba_name  text,
  home_number   text,
  home_name     text,
  resident_name text,
  birthday      date,
  turning       integer
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.can_view_birthday_report() then
    raise exception 'Not allowed to view the weekly birthday report' using errcode = '42501';
  end if;
  if p_week_start is null or extract(isodow from p_week_start) <> 1 then
    raise exception 'Week must start on a Monday (got %)', p_week_start using errcode = '22023';
  end if;
  return query select * from public.weekly_birthday_rows(p_week_start);
end;
$$;

revoke all on function public.get_weekly_birthdays(date) from public, anon;
grant execute on function public.get_weekly_birthdays(date) to authenticated;

-- ── 5. Monday task generator ─────────────────────────────────────────────────
insert into public.app_config (key, value, updated_at)
values ('birthday_report_task_roles', 'resident_services_coordinator,compliance_manager', now())
on conflict (key) do nothing;

insert into public.app_config (key, value, updated_at)
values ('birthday_report_extra_assignees', '', now())
on conflict (key) do nothing;

create unique index if not exists uq_task_birthday_report_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'birthday_report';

create or replace function public.generate_birthday_report_tasks(
  p_dry_run boolean default true,
  p_date    date    default null
)
returns table (action text, assignee_email text, title text, due_date date, report_week_start date)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today constant date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_title constant text := 'Send weekly birthday list to care homes';
  v_due   date;
  v_week  date;
  v_key   uuid;
  v_roles text[];
  v_extra text[];
  v_by    uuid;
  v_desc  text;
  v_ac    text;
  v_range text;
  v_task  uuid;
  v_n     int := 0;
  r       record;
begin
  if extract(isodow from v_today) <> 1 then
    return query select 'not a trigger day (runs Mondays, Pacific)'::text, null::text, null::text, null::date, null::date;
    return;
  end if;

  v_due  := v_today + 4;  -- Friday
  v_week := v_today + 7;  -- the FOLLOWING Monday
  v_key  := md5('birthday_report:' || v_week::text)::uuid;
  v_range := format('%s – %s',
                    trim(to_char(v_week, 'Day')) || ' ' || trim(to_char(v_week, 'Month')) || ' ' || extract(day from v_week)::int,
                    trim(to_char(v_week + 6, 'Day')) || ' ' || trim(to_char(v_week + 6, 'Month')) || ' ' || extract(day from v_week + 6)::int);
  v_desc := format(
    'Open the Weekly Birthday Report for %s (/reports/birthdays?week=%s). '
    'Use the Copy button on each LLC block and send that list to its care homes by %s.',
    v_range, v_week::text,
    trim(to_char(v_due, 'Day')) || ' ' || trim(to_char(v_due, 'Month')) || ' ' || extract(day from v_due)::int);
  v_ac := format('Every LLC''s birthday list for %s has been sent to its care homes.', v_range);

  select coalesce(array_agg(btrim(x)) filter (where btrim(x) <> ''), '{}')
    into v_roles
    from unnest(string_to_array(coalesce(
      (select c.value from public.app_config c where c.key = 'birthday_report_task_roles'),
      'resident_services_coordinator,compliance_manager'), ',')) x;

  select coalesce(array_agg(lower(btrim(x))) filter (where btrim(x) <> ''), '{}')
    into v_extra
    from unnest(string_to_array(coalesce(
      (select c.value from public.app_config c where c.key = 'birthday_report_extra_assignees'), ''), ',')) x;

  select up.id into v_by
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where fa.assigned_role = 'app_manager' and coalesce(up.is_active, false)
   order by up.created_at
   limit 1;

  for r in
    select distinct on (up.id) up.id, lower(up.email) as email
      from public.user_profile up
      left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and (
         (public.normalize_role(fa.assigned_role) = any (v_roles)
            and not coalesce(up.exclude_from_task_assignment, false))
         or lower(up.email) = any (v_extra)
       )
     order by up.id
  loop
    v_n := v_n + 1;

    if exists (select 1 from public.task t
                where t.task_type = 'birthday_report'
                  and t.source_entity_id = v_key
                  and t.assigned_to = r.id) then
      return query select 'skipped: already created'::text, r.email, v_title, v_due, v_week;
      continue;
    end if;

    if p_dry_run then
      return query select 'would create'::text, r.email, v_title, v_due, v_week;
      continue;
    end if;

    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, status, source_entity_type, source_entity_id, last_activity_at)
    values (v_title, v_desc, v_ac, v_due, 'normal', 'auto', 'birthday_report',
            r.id, v_by, 'pending', 'birthday_report', v_key, now())
    on conflict do nothing
    returning id into v_task;

    if v_task is null then
      return query select 'skipped: already created'::text, r.email, v_title, v_due, v_week;
      continue;
    end if;

    insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url,
                                     context_key, source_entity_type, source_entity_id, triggered_at, triggered_by_action,
                                     task_id, promotable)
    values ('birthday_report_due', 'task', 'info', r.id::text, v_title, v_desc, '/tasks?task=' || v_task,
            'birthday_report_' || v_week::text || '_' || r.id::text, 'task', v_task::text, now(),
            'birthday_report_schedule', v_task, false);

    return query select 'created'::text, r.email, v_title, v_due, v_week;
    v_task := null;
  end loop;

  if v_n = 0 then
    return query select 'no assignees found'::text, null::text, v_title, v_due, v_week;
  end if;
end;
$$;

revoke all on function public.generate_birthday_report_tasks(boolean, date) from public, anon, authenticated;

-- Runs every day at 15:20 UTC (07:20 PST / 08:20 PDT — always the same Pacific
-- date); acts only on Mondays. Before the 15:50 UTC send-alert-task-emails
-- digest so the email goes out the same morning.
do $$
begin
  perform cron.unschedule('birthday-report-tasks-daily')
    where exists (select 1 from cron.job where jobname = 'birthday-report-tasks-daily');
  perform cron.schedule('birthday-report-tasks-daily', '20 15 * * *',
                        'select public.generate_birthday_report_tasks(false);');
end $$;
