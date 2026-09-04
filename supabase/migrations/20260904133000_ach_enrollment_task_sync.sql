-- ============================================================================
-- ACH enrollment → task sync: the screen where the work is done tells the task.
-- ============================================================================
-- check_ach_enrollment_gaps() raises a system_alert, promote_alerts_to_tasks()
-- (20260903130000) turns it into a real task in the assignee's duty list, and
-- send-alert-task-emails tells her about it. But the ACH Setup Needed screen
-- writes public.staff_llc_ach_enrollment DIRECTLY from the client, so clicking
-- "Submitted to bank" there told the task nothing: it stayed open, stayed due on
-- the bank cutoff, and kept being chased — and the same item then had to be
-- actioned a second time in Tasks.
--
-- The task is only a NOTIFICATION that the ACH screen was missed. It must never
-- become a second place to do the work. So the enrollment row drives the task,
-- one direction only, and nothing here gives the task an action of its own.
--
-- ── WHY A TRIGGER AND NOT AN RPC ────────────────────────────────────────────
-- The screen writes the table directly, the payout run writes it, and so do
-- manual corrections in the SQL editor. A trigger catches every path; an RPC
-- would only catch the one the screen happens to call today.
--
-- ── FIVE PLACES THE SPEC MET THE LIVE SCHEMA ────────────────────────────────
-- Each is deliberate and each is called out in the PR body:
--
--  1. NO DETECTOR CHANGE WAS NEEDED. The brief allowed for adding
--     subject_staff_id / subject_llc_id to system_alert if the detector did not
--     already carry the ids structurally. It does: check_ach_enrollment_gaps
--     writes context_key = 'ach_gap:<staff_id>:<llc_id>' on every alert it
--     raises, and system_alert_open_context_key_uidx makes that key unique
--     among open alerts. That is an exact structured match on the ids — no
--     title or description parsing anywhere below — so the detector is left
--     completely untouched and there is nothing to backfill.
--
--  2. AFTER INSERT **OR** UPDATE, not AFTER UPDATE alone. The brief said UPDATE.
--     But markSubmitted()/markApproved() in src/lib/achEnrollmentData.js UPSERT,
--     and the majority of gap rows have no enrollment record at all (the
--     detector's own left join is `e.status is distinct from 'active'`, which
--     includes "no row"). For those — the common case — the first click is an
--     INSERT, and an UPDATE-only trigger would miss exactly the path this work
--     exists to close. INSERT is treated as a transition from (null status,
--     null submitted_on), which is what it is.
--
--  3. TASK CLOSURE GOES THROUGH resolve_alert_tasks(). It already closes as
--     'cancelled' with closed_at + review_note (the repo's terminal-but-not-
--     approved state, 20260725000000). This migration resolves the alert and
--     calls that function; it adds no second closure path.
--
--  4. WHAT "ONLY FORWARD" HAS TO MEAN. The brief said the recheck date may move
--     the due date "ONLY forward and never past the bank cutoff already on the
--     task". Read strictly — forward meaning later than the due date it has now
--     — the rule is a no-op in every case: the cutoff IS the task's due date
--     (promote_alerts_to_tasks reads it out of the detector's "Submit to the
--     bank by Sep 08" line), so `least(recheck, cutoff)` can never exceed it and
--     the due date could never move at all. The reading implemented here keeps
--     both clauses live: cap at the cutoff, then floor at TODAY — the due date
--     never lands in the past (which would fire the overdue sweep the moment
--     she submitted) and never lands past the bank cutoff. So:
--        cutoff Sep 08, submitted Sep 04 -> recheck Sep 09 is past the cutoff:
--                                           stays Sep 08, second comment says so
--        cutoff Sep 30, submitted Sep 04 -> due moves in to Sep 09, the day the
--                                           bank should have answered
--        cutoff Aug 25 (already stale)   -> due moves forward to today
--
--  5. COMMENT AUTHORSHIP. task_comment.author_id is NOT NULL and FKs to
--     user_profile, so a comment needs a real person. The actor is auth.uid()
--     (the operator clicking in the screen). When the writer is not a logged-in
--     user — the payout run, a manual SQL correction — there is no such id, so
--     the comment is filed against the task's own assignee and the BODY names
--     who really did it ("by the payout run or a manual correction"). Filing it
--     under nobody is not an option the column allows, and dropping the comment
--     would lose the audit trail.
--
-- ── NON-BLOCKING BY CONSTRUCTION ────────────────────────────────────────────
-- The whole body is wrapped in BEGIN/EXCEPTION WHEN OTHERS, which logs a
-- warning and returns NEW. Failing to sync a task must never block the
-- enrollment write — the enrollment IS the money-critical record; the task is
-- bookkeeping about it.
-- ============================================================================

-- ── 1. Business days ────────────────────────────────────────────────────────
-- Weekends only. There is NO holiday calendar in this repo — no holiday table
-- exists and inventing one is out of scope — so a bank holiday inside the
-- window makes this optimistic by a day. That is the same rule the detector
-- itself already uses to compute setup_by (`extract(dow from g) between 1 and
-- 5`), so the recheck date and the cutoff are computed on one convention.
--
-- IMMUTABLE and date-only: no now(), no timezone, nothing that could make this
-- depend on when or where it is called.
create or replace function public.add_business_days(p_from date, p_n int)
returns date
language plpgsql
immutable
as $$
declare
  v_date date := p_from;
  v_left int  := greatest(coalesce(p_n, 0), 0);
begin
  if p_from is null then
    return null;
  end if;
  -- One day at a time, counting only Mon-Fri. isodow: 6 = Saturday, 7 = Sunday.
  while v_left > 0 loop
    v_date := v_date + 1;
    if extract(isodow from v_date) < 6 then
      v_left := v_left - 1;
    end if;
  end loop;
  return v_date;
end;
$$;

comment on function public.add_business_days(date, int) is
  'p_from plus p_n business days, skipping Saturdays and Sundays. No holiday '
  'calendar — this repo has no holiday table — so a bank holiday in the window '
  'makes the result optimistic by a day. Matches the weekday-only rule '
  'check_ach_enrollment_gaps already uses for setup_by.';

-- ── 2. The sync ─────────────────────────────────────────────────────────────
create or replace function public.sync_ach_enrollment_to_task()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_today      date := (now() at time zone 'America/Los_Angeles')::date;
  v_op         text := tg_op;
  v_old_status text := case when tg_op = 'UPDATE' then old.status else null end;
  v_old_subm   date := case when tg_op = 'UPDATE' then old.submitted_on else null end;
  -- The exact key check_ach_enrollment_gaps writes. Structured ids, not prose.
  v_ctx        text := 'ach_gap:' || new.staff_id::text || ':' || new.llc_id;
  v_alert      public.system_alert%rowtype;
  v_task       public.task%rowtype;
  v_actor      uuid;
  v_actor_name text;
  v_author     uuid;
  v_cutoff     date;
  v_recheck    date;
  v_new_due    date;
  v_reopened   int := 0;
begin
  begin
    -- Nothing we track changed → do nothing at all. An edit to account_last4,
    -- bank_name, notes or payee_name_at_bank must not touch anybody's task.
    if v_op = 'UPDATE'
       and new.submitted_on is not distinct from old.submitted_on
       and new.status      is not distinct from old.status then
      return new;
    end if;

    -- Who is doing this. Null for the payout run and for manual SQL.
    v_actor := auth.uid();
    if v_actor is not null then
      select coalesce(nullif(trim(up.display_name), ''),
                      nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
                      up.email)
        into v_actor_name
        from public.user_profile up
       where up.id = v_actor;
    end if;
    v_actor_name := coalesce(v_actor_name, 'the payout run or a manual correction');

    -- The open alert for this exact (staff, company). At most one can exist:
    -- system_alert_open_context_key_uidx is unique on context_key where
    -- resolved_at is null.
    select * into v_alert
      from public.system_alert a
     where a.alert_type = 'ach_enrollment_gap'
       and a.context_key = v_ctx
       and a.resolved_at is null
     order by a.triggered_at desc nulls last, a.created_at desc nulls last
     limit 1;

    -- ── APPROVED: the payee is live at the bank ───────────────────────────
    -- Resolve NOW rather than waiting for tomorrow's detector run — the whole
    -- complaint is that the task keeps chasing work that is already done.
    if new.status = 'active' and v_old_status is distinct from 'active' then
      if v_alert.id is not null then
        update public.system_alert
           set resolved_at    = now(),
               resolved_by    = 'ach_enrollment_sync',
               resolved_notes = 'Payee approved at the bank on '
                                || to_char(coalesce(new.approved_on, v_today), 'Mon DD, YYYY') || '.',
               updated_at     = now()
         where id = v_alert.id;

        -- The repo's ONE closure path: cancels the task, stamps closed_at, and
        -- copies resolved_notes into review_note. No second closure here.
        perform public.resolve_alert_tasks();
      end if;
      return new;
    end if;

    -- ── SUBMITTED TO THE BANK: do NOT close anything ──────────────────────
    -- The payee is not usable yet. The task stays open and stays hers; all that
    -- changes is when she is next asked about it, and the thread now says why.
    if new.submitted_on is not null and v_old_subm is null then
      if v_alert.id is null or v_alert.task_id is null then
        return new;                        -- no alert, or it was never promoted
      end if;

      select * into v_task from public.task where id = v_alert.task_id;
      if v_task.id is null or v_task.status in ('approved', 'cancelled') then
        return new;                        -- already finished; leave it finished
      end if;

      -- The bank cutoff is the due date promote_alerts_to_tasks() read out of
      -- the detector's description ("Submit to the bank by Sep 08"). It is the
      -- ceiling: a recheck later than the cutoff is not a recheck, it is a
      -- missed payroll.
      v_cutoff  := v_task.due_date;
      v_recheck := public.add_business_days(new.submitted_on, 3);

      -- Never past the cutoff, and never into the past. See the header note on
      -- what "only forward" has to mean for this rule to do anything at all.
      v_new_due := least(v_recheck, v_cutoff);
      v_new_due := greatest(v_new_due, v_today);
      v_new_due := coalesce(v_new_due, v_task.due_date);

      update public.task
         set due_date         = v_new_due,
             -- Same bookkeeping the Tasks screen does on a due-date edit: the
             -- reminder sweep's "already fired" guard is (reminder_stage,
             -- last_reminder_at), so clearing both makes it re-evaluate against
             -- the NEW date instead of treating an old stage as already served.
             reminder_stage   = case when v_new_due <> v_task.due_date then null else v_task.reminder_stage end,
             last_reminder_at = case when v_new_due <> v_task.due_date then null else v_task.last_reminder_at end,
             -- Activity restarts the silence clock and cancels any snooze,
             -- exactly as postTaskComment()/stampActivity() do in the app.
             last_activity_at = now(),
             snoozed_until    = null,
             updated_at       = now()
       where id = v_task.id;

      -- Comment 1: what happened, who did it, and when to look again.
      v_author := coalesce(v_actor, v_task.assigned_to);
      if v_author is not null then
        insert into public.task_comment (task_id, author_id, body, attachments)
        values (
          v_task.id, v_author,
          'Submitted to the bank on ' || to_char(new.submitted_on, 'Mon DD, YYYY')
            || ' by ' || v_actor_name || '. Waiting on approval — re-check on '
            || to_char(v_new_due, 'Mon DD, YYYY') || '.',
          '[]'::jsonb);

        -- Comment 2, only when three business days lands past the cutoff. Said
        -- out loud because the due date deliberately did NOT move in that case,
        -- and silence would read as the rule having been forgotten.
        if v_recheck is not null and v_cutoff is not null and v_recheck > v_cutoff then
          insert into public.task_comment (task_id, author_id, body, attachments)
          values (
            v_task.id, v_author,
            'Three business days from submission is '
              || to_char(v_recheck, 'Mon DD, YYYY') || ', which is after the bank cutoff of '
              || to_char(v_cutoff, 'Mon DD, YYYY') || '. The due date stays on the cutoff — if the '
              || 'bank has not approved the payee by then, this period goes out as a live check.',
            '[]'::jsonb);
        end if;
      end if;

      -- No task_comment system_alert and no email, deliberately: the person who
      -- would be notified is the person who just clicked the button.
      return new;
    end if;

    -- ── PAYEE REMOVED AT THE BANK: reopen ─────────────────────────────────
    -- Something that disappears must not stay silently closed.
    if v_op = 'UPDATE' and v_old_status = 'active' and new.status is distinct from 'active' then
      if v_alert.id is null then
        -- Most recent alert for this pair, resolved or not, and un-resolve it.
        select * into v_alert
          from public.system_alert a
         where a.alert_type = 'ach_enrollment_gap'
           and a.context_key = v_ctx
         order by a.triggered_at desc nulls last, a.created_at desc nulls last
         limit 1;

        if v_alert.id is not null then
          update public.system_alert
             set resolved_at = null, resolved_by = null, resolved_notes = null, updated_at = now()
           where id = v_alert.id;
        end if;
      end if;

      if v_alert.task_id is not null then
        select * into v_task from public.task where id = v_alert.task_id;

        update public.task
           set status           = 'pending',
               closed_at        = null,
               due_date         = v_today,
               review_note      = null,   -- the auto-close note no longer applies
               reminder_stage   = null,
               last_reminder_at = null,
               snoozed_until    = null,
               last_activity_at = now(),
               updated_at       = now()
         where id = v_alert.task_id
           and status = 'cancelled';
        get diagnostics v_reopened = row_count;

        v_author := coalesce(v_actor, v_task.assigned_to);
        if v_reopened > 0 and v_author is not null then
          insert into public.task_comment (task_id, author_id, body, attachments)
          values (
            v_alert.task_id, v_author,
            'The bank payee is no longer active at this company (status is now "'
              || coalesce(new.status, 'unknown') || '", changed by ' || v_actor_name
              || '). Reopened and due today — this worker cannot be paid by ACH here until '
              || 'the payee is set up again.',
            '[]'::jsonb);
        end if;
      end if;
      return new;
    end if;

  exception when others then
    -- NEVER raise. The enrollment write is the money-critical one; a task that
    -- failed to sync is a warning in the Postgres log, not a blocked payroll.
    raise warning 'sync_ach_enrollment_to_task: staff=% llc=% op=% failed: %',
      new.staff_id, new.llc_id, tg_op, sqlerrm;
  end;

  return new;
end;
$$;

comment on function public.sync_ach_enrollment_to_task() is
  'Keeps the task raised from an ach_enrollment_gap alert in step with the '
  'enrollment record the ACH Setup Needed screen writes, so the same item is '
  'never actioned twice. Submitted → comment + recheck date (never closes). '
  'Approved → resolves the alert and lets resolve_alert_tasks() close the task. '
  'Payee removed → reopens both. Matches the alert on '
  'context_key = ach_gap:<staff_id>:<llc_id>. Never raises.';

-- ── 3. The trigger ──────────────────────────────────────────────────────────
-- INSERT as well as UPDATE: see header note 2 — the screen upserts, and for a
-- worker with no enrollment record the first click is an INSERT.
drop trigger if exists trg_ach_enrollment_task_sync on public.staff_llc_ach_enrollment;
create trigger trg_ach_enrollment_task_sync
  after insert or update on public.staff_llc_ach_enrollment
  for each row execute function public.sync_ach_enrollment_to_task();

revoke all on function public.add_business_days(date, int) from public;
grant execute on function public.add_business_days(date, int) to authenticated, service_role;

notify pgrst, 'reload schema';

-- ── Observability ───────────────────────────────────────────────────────────
--   -- Every open ACH gap, the alert it raised, and the task it became:
--   select e.staff_id, e.llc_id, e.status, e.submitted_on,
--          a.id as alert_id, a.resolved_at, t.status as task_status, t.due_date
--     from staff_llc_ach_enrollment e
--     left join system_alert a
--       on a.alert_type = 'ach_enrollment_gap'
--      and a.context_key = 'ach_gap:' || e.staff_id::text || ':' || e.llc_id
--     left join task t on t.id = a.task_id
--    order by e.updated_at desc;
--
--   -- Anything the trigger could not sync shows up as a WARNING in the
--   -- Postgres logs prefixed 'sync_ach_enrollment_to_task:'.
