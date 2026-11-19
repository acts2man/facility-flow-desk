-- ════════════════════════════════════════════════════════════════════════════
-- Recurring Tasks management screen (/recurring-tasks) — READ-ONLY support.
--
-- WHAT THIS MIGRATION DOES: it adds three new READ-ONLY functions, and nothing
-- else. It creates no table, adds no column, changes no policy, changes no
-- grant on an existing object, adds no trigger, touches no cron job and
-- changes no recurring_task_template row. Every name below is NEW, so nothing
-- is dropped or replaced. In particular it does not go near
-- generate_recurring_tasks(), task_recurring_task_guard(),
-- recurring_task_insert_copy() or anything else that creates, moves or closes
-- a task.
--
-- WHY IT IS NEEDED AT ALL (the screen is otherwise app code):
--   1. The next N dates for one template. The only date function a browser may
--      call is preview_recurring_tasks(), which walks forward at most 60 WORK
--      days. Measured on live 2026-11-18: at that ceiling five of the sixteen
--      templates return only 2-3 of their next 5 dates (the monthly ones —
--      five monthly occurrences is about five months, the ceiling is under
--      three), and the call costs ~1.3s and ~730 rows. The per-template rule
--      functions that answer it directly (recurring_task_creates_on,
--      recurring_task_due_date) are deliberately NOT executable by
--      authenticated, so the answer has to come from a function like this one.
--   2. The daily job's live state. `authenticated` has NO privilege of any kind
--      on cron.job, so the screen cannot truthfully say whether the job is on
--      without a reader.
--   3. One round trip instead of ~33. recurring_task_overview() returns the
--      per-template recipients, next dates and miss counts in a single call.
--
-- ACCESS: all three raise 42501 for anyone who is not an executive director or
-- app manager, through the SAME predicate the rest of the module uses
-- (public.can_manage_recurring_tasks()). anon and service_role get no EXECUTE.
-- Client twin: RECURRING_TASK_MANAGER_ROLES / canManageRecurringTasks() in
-- src/lib/recurringTasks.js, checked against this predicate's role array by
-- src/lib/__tests__/recurringTasksManagement.test.js.
--
-- THE JOB SWITCH IS NOT HERE. Nothing in this file can enable, disable or run
-- anything: recurring_task_job_state() only SELECTs, and the job name it reads
-- is hard-coded (not a parameter) so it can never be aimed at another job.
-- It deliberately never returns cron.job.command — cron command text has
-- carried secrets in this project (CLAUDE.md §11).
--
-- Dates are Pacific: (now() at time zone 'America/Los_Angeles')::date.
-- Proof (live, inside a transaction that ends in RAISE EXCEPTION):
--   supabase/tests/recurring_tasks/04_management_screen_rollback_test.sql
-- Throwaway-Postgres proof: scripts/verify-recurring-tasks-management-sql.sh
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. The next N creation dates for one template ───────────────────────────
-- Walks calendar days forward and asks the SAME functions the generator asks
-- (recurring_task_creates_on for "does it create on this day",
-- recurring_task_due_date for "when is it then due"), so the screen can never
-- drift from the real schedule — there is no second copy of the cadence rules.
--
-- It does NOT skip a paused template: the screen must be able to show an
-- executive what a template WOULD do before they unpause it.
--
-- It is a FORECAST of creation days, not a promise. Two things it does not
-- model, both of which only ever REMOVE a date on the day itself:
--   • the generator skips an occurrence when another occurrence of the same
--     template is already due that day (recorded as 'skipped_day' /
--     'merged_holiday'), which needs run state that does not exist yet;
--   • recipients and the holidays table can change before the date arrives.
-- p_count is clamped to 1..20 and the scan is hard-capped at 800 calendar days,
-- so a template that can never occur returns rows=0 and cannot loop.
create or replace function public.recurring_task_next_dates(
  p_template_id uuid,
  p_count       int  default 5,
  p_from        date default null)
returns table (occurrence_date date, due_date date)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  t         public.recurring_task_template;
  d         date;
  v_found   int := 0;
  v_scanned int := 0;
  v_want    constant int := least(greatest(coalesce(p_count, 5), 1), 20);
begin
  if not public.can_manage_recurring_tasks() then
    raise exception 'Only an executive director or app manager can manage recurring tasks'
      using errcode = '42501';
  end if;

  select * into t from public.recurring_task_template tt where tt.id = p_template_id;
  if not found then
    return;                                   -- unknown id: no rows, not an error
  end if;

  -- Never earlier than the template's own start date (the generator's filter).
  d := greatest(coalesce(p_from, (now() at time zone 'America/Los_Angeles')::date), t.start_date);

  while v_found < v_want and v_scanned < 800 loop
    exit when t.end_date is not null and d > t.end_date;
    if public.recurring_task_creates_on(t, d) then
      occurrence_date := d;
      due_date        := public.recurring_task_due_date(t.due_rule, t.due_work_days, d);
      return next;
      v_found := v_found + 1;
    end if;
    d         := d + 1;
    v_scanned := v_scanned + 1;
  end loop;
end;
$$;

revoke all on function public.recurring_task_next_dates(uuid, int, date) from public, anon, service_role;
grant execute on function public.recurring_task_next_dates(uuid, int, date) to authenticated;

-- ── 2. The daily job's live state (read only, one hard-coded job) ───────────
-- The screen's banner. Returns NO ROWS when the job does not exist, which the
-- page shows as "not registered" — never as "on".
--
-- The job name is a constant on purpose: with no parameter there is no way to
-- point this at another job, and nothing here can change a job. command is
-- never returned (secrets); return_message is capped at 200 characters.
create or replace function public.recurring_task_job_state()
returns table (
  jobname      text,
  schedule     text,
  active       boolean,
  last_run_at  timestamptz,
  last_status  text,
  last_message text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.can_manage_recurring_tasks() then
    raise exception 'Only an executive director or app manager can manage recurring tasks'
      using errcode = '42501';
  end if;
  return query
    select j.jobname::text,
           j.schedule::text,
           j.active,
           r.start_time,
           r.status::text,
           left(r.return_message, 200)
      from cron.job j
      left join lateral (
        select d.start_time, d.status, d.return_message
          from cron.job_run_details d
         where d.jobid = j.jobid
         order by d.start_time desc nulls last
         limit 1
      ) r on true
     where j.jobname = 'recurring-tasks-daily';
end;
$$;

revoke all on function public.recurring_task_job_state() from public, anon, service_role;
grant execute on function public.recurring_task_job_state() to authenticated;

-- ── 3. One row per template, for the screen ─────────────────────────────────
-- Everything the list needs that is not already a column on
-- recurring_task_template (which the screen SELECTs directly under its own RLS
-- policy): who would receive it today and why, its next dates, and its misses.
--
-- recipients / next_dates come from the EXISTING functions, so this adds no
-- second opinion about either.
--
-- Miss counts separate the two kinds on purpose:
--   misses_not_completed       real misses, all time   (kind 'not_completed')
--   misses_not_completed_90d   the same, last 90 days (Pacific)
--   misses_info                information only: 'skipped_day' + 'merged_holiday'
-- CLAUDE.md / docs/RECURRING_TASKS.md: count 'not_completed' only.
create or replace function public.recurring_task_overview(p_next_count int default 5)
returns table (
  template_id              uuid,
  recipients               jsonb,
  next_dates               jsonb,
  misses_not_completed     int,
  misses_not_completed_90d int,
  misses_info              int,
  last_miss_date           date)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today constant date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if not public.can_manage_recurring_tasks() then
    raise exception 'Only an executive director or app manager can manage recurring tasks'
      using errcode = '42501';
  end if;
  return query
    select t.id,
           coalesce((
             select jsonb_agg(jsonb_build_object(
                      'user_id',   rr.user_id,
                      'full_name', rr.full_name,
                      'email',     rr.email,
                      'reason',    rr.reason)
                    order by rr.full_name, rr.user_id)
               from public.recurring_task_recipients(t.id) rr
           ), '[]'::jsonb),
           coalesce((
             select jsonb_agg(jsonb_build_object(
                      'occurrence_date', nd.occurrence_date,
                      'due_date',        nd.due_date)
                    order by nd.occurrence_date)
               from public.recurring_task_next_dates(t.id, p_next_count) nd
           ), '[]'::jsonb),
           coalesce((select count(*) from public.recurring_task_miss m
                      where m.template_id = t.id and m.kind = 'not_completed'), 0)::int,
           coalesce((select count(*) from public.recurring_task_miss m
                      where m.template_id = t.id and m.kind = 'not_completed'
                        and m.task_date >= v_today - 90), 0)::int,
           coalesce((select count(*) from public.recurring_task_miss m
                      where m.template_id = t.id and m.kind <> 'not_completed'), 0)::int,
           (select max(m.task_date) from public.recurring_task_miss m
             where m.template_id = t.id and m.kind = 'not_completed')
      from public.recurring_task_template t
     order by t.title;
end;
$$;

revoke all on function public.recurring_task_overview(int) from public, anon, service_role;
grant execute on function public.recurring_task_overview(int) to authenticated;

comment on function public.recurring_task_next_dates(uuid, int, date) is
  'Recurring Tasks screen: the next N creation/due dates for one template, from the generator''s own rule functions. Read only. Executive director / app manager only.';
comment on function public.recurring_task_job_state() is
  'Recurring Tasks screen: the live state of the recurring-tasks-daily cron job (name hard-coded; never returns command). Read only. Executive director / app manager only.';
comment on function public.recurring_task_overview(int) is
  'Recurring Tasks screen: one row per template with recipients, next dates and miss counts. Read only. Executive director / app manager only.';
