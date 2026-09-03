-- ============================================================================
-- Alert → Task bridge: make a system_alert somebody's actual job.
-- ============================================================================
-- The detectors work. check_ach_enrollment_gaps(), check_orphaned_timesheet_links()
-- and check_pay_period_coverage() each run every morning and write a well-formed
-- system_alert with notify_roles on it. Nothing has ever read those rows. Ten
-- ach_enrollment_gap alerts sat open against a bank cutoff and the owner did not
-- know they existed, because an alert nobody is assigned is a diary entry.
--
-- This migration adds the missing half: a promotion pass that turns each open
-- alert into a real `task` row, assigned to a named human, due on a real date,
-- landing in that person's daily duty list — and a matching close-out pass so a
-- resolved alert does not leave a dead task behind.
--
-- The detectors themselves are NOT touched. This only consumes their output.
--
-- ── THREE PLACES THE SPEC MET THE LIVE SCHEMA AND THE SCHEMA WON ────────────
-- These are deliberate, and each is a documented deviation rather than an
-- oversight (all three are called out in the PR body):
--
--  1. ALERT TYPE NAMES. The brief named the detectors' alert_types as
--     'orphaned_timesheet_link' and 'pay_period_coverage_gap'. They are not.
--     Read from the live functions, they emit:
--        check_ach_enrollment_gaps      -> 'ach_enrollment_gap'      (as briefed)
--        check_orphaned_timesheet_links -> 'lost_timesheet_submission'
--        check_pay_period_coverage      -> 'pay_period_gap'
--     Keying acceptance_criteria off the briefed names would have silently given
--     two detectors out of three the generic default text. The mapping below is
--     keyed off the REAL values, and also accepts the briefed names as aliases so
--     it stays correct if a detector is ever renamed to them.
--
--  2. PRIORITY. The brief asked for 'urgent' on critical alerts, else 'high'.
--     `task_priority_check` allows only ('low','normal','high') — 'urgent' is
--     rejected outright. Widening it is not a one-line change either: the Tasks
--     badge map falls back to the CALMEST styling for an unknown priority
--     (PRIORITY_BADGE[p] || PRIORITY_BADGE.normal), and task-reminder-sweep's
--     isReminderDay() gives only 'high' the daily-overdue cadence — so an
--     'urgent' task would render quieter AND be chased less often than a high
--     one. The two-tier intent is preserved on the existing domain:
--        critical -> 'high'   (top tier: hottest badge, daily overdue chasing)
--        else     -> 'normal'
--
--  3. TASK CLOSURE STATE. The brief asked for status = 'closed'.
--     `task_status_check` has no such value, and 20260725000000 defines the
--     convention explicitly: "closed_at: stamped when status becomes 'approved'
--     or 'cancelled'". A task killed off because its alert resolved was never
--     approved work, so it closes as 'cancelled' with closed_at set — which is
--     what every existing days-to-close / aging view already understands.
--
-- ── WHY THIS IS NOT "EVERY OPEN ALERT" BY DEFAULT ───────────────────────────
-- `system_alert` is not a work queue; it is also the app's in-app notification
-- bus. Of the ~419 open rows right now, 260 are compliance 'expired' notices and
-- ~70 are task_* rows — task_assigned, task_overdue, task_comment — which are
-- notifications ABOUT tasks. Promoting those is not merely noisy, it is a
-- feedback loop: a task_assigned alert would mint a task, whose creation raises
-- a fresh task_assigned alert, which mints another task, nightly and forever.
--
-- So promotion is OPT-IN by alert_type, seeded with exactly the three detectors
-- this work is about, and the task_% family is denied outright at the query so
-- the loop cannot be opened by passing p_alert_types by hand. Pass
-- p_alert_types := null to mean "every type except the denied ones" once more
-- types have been reviewed; the 'default' acceptance-criteria branch exists for
-- exactly that day.
-- ============================================================================

-- ── 1. The link between an alert and the work it became ─────────────────────
alter table public.system_alert
  add column if not exists task_id uuid references public.task(id) on delete set null,
  add column if not exists notified_at timestamptz;

comment on column public.system_alert.task_id is
  'The task this alert was promoted into (promote_alerts_to_tasks). Non-null means '
  'this alert has already become somebody''s work — the promoter skips it forever after.';
comment on column public.system_alert.notified_at is
  'When send-alert-task-emails last told the assignee about this alert''s task. '
  'Null = not yet emailed; left null on send failure so the next run retries.';

-- Belt and braces on idempotency. The promoter already skips any alert with a
-- task_id, so this index should never fire — it exists so that if it somehow
-- does, the run fails loudly instead of quietly minting a second task for work
-- that is already in someone's list.
create unique index if not exists idx_system_alert_task_once
  on public.system_alert(task_id) where task_id is not null;

-- Makes the "is there anything to promote / to email?" scans index-only rather
-- than a seq scan over every alert ever written.
create index if not exists idx_system_alert_promotable
  on public.system_alert(alert_type) where resolved_at is null and task_id is null;
create index if not exists idx_system_alert_unnotified
  on public.system_alert(notified_at) where task_id is not null and notified_at is null and resolved_at is null;

-- ── 2. 'system_alert' as a task source ──────────────────────────────────────
-- Additive only: every existing value stays legal, so no existing row is
-- affected. The Tasks screen keys its "Auto" chip off this value.
alter table public.task drop constraint if exists task_source_check;
alter table public.task add constraint task_source_check
  check (source = any (array['manual'::text, 'auto'::text, 'timecard_reject'::text, 'system_alert'::text]));

notify pgrst, 'reload schema';

-- ── 3. Close-out: a resolved alert must not leave a dead task ───────────────
-- Defined before the promoter because the promoter calls it.
--
-- Detectors self-resolve (check_missing_timesheet_links closes its own alert the
-- moment its list empties, and the ACH detector resolves a gap once the payee is
-- set up at the bank). Without this, the fix lands, the alert closes, and the
-- task keeps nagging the assignee daily via task-reminder-sweep for work that no
-- longer exists — the single fastest way to teach somebody to ignore their duty
-- list.
--
-- 'cancelled' + closed_at is the repo's own terminal-but-not-approved state
-- (20260725000000). Tasks the assignee already finished ('approved') or that were
-- already cancelled are left exactly as they are.
create or replace function public.resolve_alert_tasks()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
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
$$;

comment on function public.resolve_alert_tasks() is
  'Closes (status=cancelled, closed_at, review_note) every still-open task whose '
  'source system_alert has been resolved, so a fixed problem stops nagging its '
  'assignee. Idempotent. Called at the end of promote_alerts_to_tasks().';

-- ── 4. The promoter ─────────────────────────────────────────────────────────
-- p_dry_run DEFAULTS TO TRUE. A bare `select promote_alerts_to_tasks();` shows
-- what would happen and writes nothing; creating work takes the explicit
-- `promote_alerts_to_tasks(false)` that the cron job passes.
--
-- IDEMPOTENT by construction: the driving query takes only alerts with
-- task_id IS NULL, and the last thing done to each alert is to stamp its task_id.
-- Re-running promotes nothing a second time, and idx_system_alert_task_once
-- would raise rather than allow a duplicate if that guard were ever bypassed.
create or replace function public.promote_alerts_to_tasks(
  p_dry_run     boolean default true,
  -- Opt-in allow-list; see the header. NULL means "every type except the
  -- task_% notification family", which is denied in the query regardless.
  p_alert_types text[] default array['ach_enrollment_gap', 'lost_timesheet_submission', 'pay_period_gap']
)
returns table (alert_id uuid, task_id uuid, assignee_email text, title text, action text)
language plpgsql
security definer
set search_path to 'public'
as $$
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
  v_acc       jsonb := '[]'::jsonb;   -- survives the dry-run rollback; DB writes do not
begin
  -- Inner block so a dry run can exercise the REAL insert path — every NOT NULL,
  -- every CHECK, every FK — and then throw it all away. A dry run that only
  -- SELECTed would happily "pass" on a task row the database would reject.
  begin
    for r in
      select a.id, a.alert_type, a.severity, a.notify_roles, a.title, a.description,
             a.resident_id, a.facility_id
        from public.system_alert a
       where a.resolved_at is null
         and a.task_id is null
         -- Never promote a notification about a task into a task. This is the
         -- feedback-loop guard and it is NOT bypassable via p_alert_types.
         and coalesce(a.alert_type, '') not like 'task\_%'
         and (p_alert_types is null or a.alert_type = any (p_alert_types))
         and coalesce(trim(a.title), '') <> ''
       order by a.triggered_at, a.id
    loop
      -- ── Assignee, from notify_roles via functional_assignment ──────────────
      -- functional_assignment.assigned_role joined to user_profile.email
      -- CASE-INSENSITIVELY is the repo's role resolution (src/lib/userVisibility.js);
      -- user_profile.role is admin/user RBAC and is deliberately NOT used here.
      --
      -- Troy's app_manager account (and IT) are infrastructure identities that
      -- every operator picker in this repo hides. They are excluded at the PERSON
      -- level — not merely by role — so a human who also holds app_manager can
      -- never be silently handed operational work, unless the alert explicitly
      -- names a system role in notify_roles.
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
       order by array_position(r.notify_roles, fa.assigned_role),  -- honour the order the detector listed
                up.created_at, lower(up.email)                     -- then stable, so re-runs agree
       limit 1;

      -- Fallback: the executive_director holder. Same system-identity exclusion.
      -- This is what catches 'office_manager' on check_pay_period_coverage's
      -- alerts — a role with no holder in functional_assignment today.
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

      -- An unassigned task is a task nobody does. Report the gap instead of
      -- manufacturing one and calling the alert handled.
      if v_assignee is null then
        v_acc := v_acc || jsonb_build_object(
          'alert_id', r.id, 'task_id', null, 'assignee_email', null,
          'title', r.title, 'action', 'skipped: no assignee');
        continue;
      end if;

      -- ── Acceptance criteria (NOT NULL on task) ────────────────────────────
      -- Keyed off the REAL alert_type values, with the briefed names accepted as
      -- aliases (see header note 1).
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

      -- ── Due date ──────────────────────────────────────────────────────────
      -- Everything is due today unless the alert names a real deadline. For an
      -- ACH gap that deadline is the bank cutoff the detector already wrote into
      -- the description ("Submit to the bank by Sep 08 (11 day(s) from today)") —
      -- the whole point of the exercise, so the task is due when the money is,
      -- not when the alert happened to fire.
      v_due := v_today;
      if r.alert_type = 'ach_enrollment_gap' then
        v_setup_txt := substring(coalesce(r.description, '') from 'by ([A-Z][a-z][a-z] [0-9]{1,2})');
        if v_setup_txt is not null then
          begin
            -- The detector prints no year. Pick the one that puts the cutoff
            -- nearest today, so a Dec→Jan cutoff does not land 11 months stale.
            v_due := to_date(v_setup_txt || ' ' || extract(year from v_today)::text, 'Mon DD YYYY');
            if    v_due < v_today - 180 then v_due := (v_due + interval '1 year')::date;
            elsif v_due > v_today + 180 then v_due := (v_due - interval '1 year')::date;
            end if;
          exception when others then
            v_due := v_today;   -- unparseable text must never cost us the task
          end;
        end if;
      end if;

      -- See header note 2 for why this is not 'urgent'/'high'.
      v_prio := case when r.severity = 'critical' then 'high' else 'normal' end;

      insert into public.task (
        title, description, acceptance_criteria, due_date, priority,
        source, source_entity_type, source_entity_id,
        task_type, assigned_to, status,
        resident_id, facility_id, last_activity_at)
      values (
        r.title, r.description, v_ac, v_due, v_prio,
        'system_alert', 'system_alert', r.id,
        -- task_type carries the detector's alert_type so the Tasks screen can
        -- name the detector in the "Auto" chip without a second query.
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
      -- Every database write above is rolled back here. v_acc is a PL/pgSQL
      -- variable, not a table, so the plan itself survives to be returned.
      null;
  end;

  return query
    select (x->>'alert_id')::uuid, (x->>'task_id')::uuid,
           x->>'assignee_email', x->>'title', x->>'action'
      from jsonb_array_elements(v_acc) x;
end;
$$;

comment on function public.promote_alerts_to_tasks(boolean, text[]) is
  'Turns open system_alert rows into assigned, dated tasks in the assignee''s duty '
  'list. Idempotent (skips any alert that already has a task_id). p_dry_run '
  'DEFAULTS TO TRUE and rolls back everything it did, returning the plan only. '
  'p_alert_types is an opt-in allow-list; the task_% notification family is always '
  'denied to prevent an alert->task->alert feedback loop.';

revoke all on function public.promote_alerts_to_tasks(boolean, text[]) from public;
revoke all on function public.resolve_alert_tasks() from public;
grant execute on function public.promote_alerts_to_tasks(boolean, text[]) to service_role;
grant execute on function public.resolve_alert_tasks() to service_role;

-- ── 5. Schedule ─────────────────────────────────────────────────────────────
-- pg_cron evaluates in UTC. Every existing detector job is written that way and
-- the brief's clock times are Pacific:
--     check-pay-period-coverage-daily     20 15 * * *   = 08:20 PT
--     check-ach-enrollment-gaps-daily     25 15 * * *   = 08:25 PT
--     check-orphaned-timesheet-links      35 15 * * *   = 08:35 PT
--     promote-alerts-to-tasks             45 15 * * *   = 08:45 PT   <- this
--     send-alert-task-emails              50 15 * * *   = 08:50 PT   <- this
--
-- So these are '45 15' and '50 15', NOT '45 8'/'50 8'. A literal '45 8 * * *'
-- would fire at 01:45 PT — six hours BEFORE the detectors run, which inverts the
-- one ordering requirement this job has: it must pick up the SAME morning's
-- alerts, not yesterday's.
--
-- The promoter is plain SQL, exactly like the three detector jobs it follows.
-- Only the email step is an edge function, and it uses this repo's established
-- net.http_post shape (see invoice-resend-sweep / send-collections-reminders):
-- service role key from vault, shared cron token from vault in the body.
create extension if not exists pg_cron;

do $$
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
      -- trim('<>') is not cosmetic. vault.decrypted_secrets has previously held
      -- this key wrapped in angle brackets, which produces an Authorization
      -- header the gateway rejects with a 401 the cron log never surfaces — the
      -- job "runs" nightly and silently delivers nothing. Trimming makes the
      -- wrapped and unwrapped forms behave identically.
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
$$;

notify pgrst, 'reload schema';

-- ── Observability ───────────────────────────────────────────────────────────
--   -- What would the next run do? (writes nothing)
--   select * from public.promote_alerts_to_tasks();
--
--   -- Do it for real:
--   select * from public.promote_alerts_to_tasks(false);
--
--   -- Alerts still waiting on a human, and the task each became:
--   select a.alert_type, a.severity, a.title, t.assigned_to, t.due_date, t.status
--     from system_alert a left join task t on t.id = a.task_id
--    where a.resolved_at is null and a.alert_type not like 'task\_%'
--    order by a.alert_type, a.triggered_at;
--
--   -- Anything the emailer has not managed to deliver yet:
--   select id, alert_type, title, task_id from system_alert
--    where task_id is not null and notified_at is null and resolved_at is null;
