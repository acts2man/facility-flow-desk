-- Two tasks for the Administrator Overseer for every resident appointment: get ready the day before, record the outcome the day after.
--
-- OWNER RULE (Troy, 2026-12-10): every resident appointment in the CRM makes two tasks for the overseer of that resident's home.
--   * the calendar day BEFORE the appointment  -> "Get ready for the appointment."
--   * the calendar day AFTER  the appointment  -> "Mark the appointment completed or canceled."
-- NO money, no "who took them", no staff pay here. That is a separate PR. This file writes no payment, payout, invoice or
-- contractor row and reads none.
--
-- WHAT AN "APPOINTMENT" IS. public.resident_transportation, one row per appointment, created by the ONE "Add Appointment" button on
--   the resident's PCP & Transportation tab (src/components/residents/TransportationTab.jsx). Both appointment types are covered:
--   transport_type 'motivecare' and 'private', and every appointment_category ('medical', 'other' with its subtypes). Nothing in the
--   Transportation tab's own rules is changed by this file: no column is added, no CHECK is altered, the five existing triggers on
--   that table are untouched, and the PCS / pre-scheduling / payer flow is not read.
--   resident.pcp_appointment_date / resident.cheema_appt_date (the single "next PCP appointment" date on the resident row, which
--   sync_motivecare_prep_alerts reads) are deliberately NOT a source here: they are one overwritten date per resident, not an
--   appointment record. 0 residents carried a future value on 2026-12-10, so nothing is missed today. Whether they should also make
--   tasks is an open owner question.
--
-- NOTHING CREATED TASKS FROM APPOINTMENTS BEFORE THIS FILE (read on live 2026-12-10): no trigger on resident_transportation writes a
--   task; generate_transportation_payment_tasks is a twice-monthly PAYMENT task and reads no appointment row; sync_motivecare_prep_alerts
--   writes a system_alert (not a task) for the RSC, and its alert type is not in promote_alerts_to_tasks' allow-list. The care-home
--   "Appointments" tab reads task rows whose task_type starts 'Appointment:' - there are 0 of those, so it renders empty. Both existing
--   mechanisms are left exactly as they are.
--
-- THE SWITCH. overseer_rule 'appointment_tasks_enabled', seeded FALSE (on conflict do nothing, so re-applying never flips it on).
--   While it is false the trigger returns before it reads or writes anything. overseer_rule has RLS on with no policy and no grant to
--   anon / authenticated, so no signed-in login can turn this on; only the owner can (see the end of this file).
--
-- WHO. public.appointment_task_overseer(facility) resolves the home's overseer through the ONE existing definition of "her homes",
--   public.overseer__my_homes() (20261203040000). It borrows each active overseer's sign-in claim for the length of her turn and puts
--   the previous claim back on both the normal and the error path - the same device supabase/tests/overseer_portal/06_sweep_test.sql and
--   generate_past_due_timesheet_tasks use. There is no second copy of the home-access rule.
--   An overseer counts when her login is active, is not exclude_from_task_assignment, and holds a home_overseer functional_assignment
--   row (normalize_role, the same any-row test overseer_lock_applies() uses).
--   NOBODY, or MORE THAN ONE, -> NULL and NO TASK. The home is never guessed at and no task is parked on a stand-in.
--   On 2026-12-10, 15 of the 29 active main homes had no overseer, and 34 of the 44 appointments in the previous nine weeks belonged to
--   residents in those homes. Those appointments make no task. That is reported to the owner, not worked around here.
--
-- WHICH HOME. public.appointment_task_home(resident) = Assignment -> Bed -> Room -> Facility on the resident's ACTIVE assignment
--   (CLAUDE.md rule 1; resident.assigned_facility_id is never read), limited to facility_type 'main', status 'active' and a numeric
--   home_number, and never home '5' (the pilot test home, as CARE_HOME_REPORT_EXCLUDED_HOME_NUMBERS excludes it). No active
--   assignment (a discharged resident, or one not placed) -> no home -> no task.
--
-- DUE DATES. The literal calendar day before and after, in Pacific time: appointment_date - 1 and appointment_date + 1. There is NO
--   weekend or holiday rule, because the owner has not given one: a Monday appointment puts "get ready" on Sunday, and a Friday
--   appointment puts "record the outcome" on Saturday. Reported, not invented. (Compare past_due_task_due_date, which DOES shift -
--   that rule was an explicit owner decision for a different task and is not reused here.)
--
-- ONE PAIR PER APPOINTMENT. source_entity_type 'resident_appointment', source_entity_id = the appointment's own id, task_type
--   'appointment_prep' / 'appointment_followup', and a partial unique index on (source_entity_id, task_type). Editing an appointment
--   ten times still leaves exactly two tasks: the sync UPDATEs the pair it finds and inserts with `on conflict do nothing`.
--
-- WHAT EACH CHANGE DOES.
--   reschedule (appointment_date moves) -> both due dates move. original_due_date is cleared afterwards, so lateness is measured
--       against the appointment's CURRENT date. (task_due_date_guard stamps original_due_date on any date change to an overseer's
--       task, and v_task_metrics.days_late reads coalesce(original_due_date, due_date); without the clear, a postponed appointment
--       would read as late in the overseer accountability report.)
--   cancel (status 'cancelled')        -> the day-before task is closed (status 'cancelled'); the day-after task STAYS OPEN and its
--       description is rewritten to say the appointment was cancelled, so she still records what happened. She closes it with
--       Mark done (reviewer_id = assignee, so that closes it straight to approved).
--   complete (status 'completed')      -> the day-after task is closed as approved. The day-before task is left exactly as it is: if
--       she never marked it done it stays open and counts in the report. Only a cancellation or the removal of the appointment closes
--       the day-before task for her.
--   un-cancel (back to 'scheduled')    -> a task this file closed for a cancellation is reopened (status 'pending') on the new dates,
--       so a cancel-then-rebook is not a dead end. A task the overseer closed herself is never reopened.
--   the appointment row is deleted     -> both open tasks are closed 'cancelled'. Nothing is deleted; the history stays.
--   the home's overseer changes        -> assigned_to, reviewer_id and facility_id are moved to the new overseer, with a task_event.
--   no longer eligible (no home, no overseer, the appointment_date cleared, the resident soft-deleted) -> open tasks are closed
--       'cancelled' with the reason. Nothing is created.
--
-- EMAIL: NONE, deliberately. This writes NO system_alert (system_alert is readable by every signed-in login, and the 15:50 UTC
--   send-alert-task-emails digest emails any alert carrying a task_id) and NO thread or message. The 15:00 UTC reminder sweep
--   (supabase/functions/task-reminder-sweep, ACTIVE, cron job 10) reads every open task with no task-type filter, so BOTH new types are
--   added to its SKIP_SWEEP_TASK_TYPES set in the same pull request. That function is deployed BY HAND: deploy it BEFORE this switch is
--   turned on, or the 8-16 tasks a week this makes become 8-16 emails a week plus overdue repeats. On 2026-12-08 a walkthrough reminder
--   run sent 44-59 emails in one go; this file must not add to that.
--
-- IT NEVER BREAKS AN APPOINTMENT SAVE. The trigger wraps the whole sync in an exception handler that raises a WARNING and returns, the
--   same way trg_placement_payout_lead does, so a fault here can never stop the Transportation tab from saving. The sync is also
--   available on its own: select * from public.appointment_task_sync('<appointment id>');  (dry run by default, writes nothing).
--
-- NO BACKFILL AND NO CRON JOB. Appointments that already exist are left alone (3 were dated today or later on 2026-12-10). There is no
--   sweep and no scheduled job in this file, so turning the switch on affects appointments written or edited after that moment only.
--
-- GRANTS: PUBLIC and anon are revoked on every function here. appointment_task_sync is not granted to authenticated either - the
--   trigger (which runs as this file's owner) is the only caller in normal use.
-- ROLLBACK: supabase/rollbacks/20261210151500_rollback_appointment_overseer_tasks.sql
-- PROOF:    bash scripts/verify-appointment-overseer-tasks-sql.sh   (throwaway cluster, always rolled back)
--           bash supabase/tests/appointment_overseer_tasks/assemble.sh > proof.sql  (the same checks, runnable on live, always rolled back)
-- DOC:      docs/APPOINTMENT_OVERSEER_TASKS.md

-- ── 1. the switch, seeded off ───────────────────────────────────────────────
insert into public.overseer_rule (key, value, note)
values ('appointment_tasks_enabled', 'false'::jsonb,
        'Master switch for the two appointment tasks (day before / day after) for the home overseer. ON only on the owner''s written yes, and only after task-reminder-sweep is deployed with both types skipped.')
on conflict (key) do nothing;

create or replace function public.appointment_tasks_enabled()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select r.value in ('true'::jsonb, '"true"'::jsonb)
                     from public.overseer_rule r where r.key = 'appointment_tasks_enabled'), false)
$$;

revoke all on function public.appointment_tasks_enabled() from public, anon;

-- ── 2. one pair per appointment ─────────────────────────────────────────────
create unique index if not exists uq_task_appointment_pair_once
  on public.task (source_entity_id, task_type)
  where task_type in ('appointment_prep', 'appointment_followup');

-- ── 3. which home the resident is in ────────────────────────────────────────
-- Assignment -> Bed -> Room -> Facility on the ACTIVE assignment. resident.assigned_facility_id is a denormalized copy and is never
-- read here (CLAUDE.md rule 1). Home '5' is the pilot test home and is never included.
create or replace function public.appointment_task_home(p_resident uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select rm.facility_id
    from public.assignment a
    join public.bed b  on b.id  = a.bed_id
    join public.room rm on rm.id = b.room_id
    join public.facility f on f.id = rm.facility_id
   where p_resident is not null
     and a.resident_id = p_resident
     and a.status = 'active'
     and f.facility_type = 'main'
     and f.status = 'active'
     and f.home_number ~ '^\d+$'
     and btrim(f.home_number) <> '5'
   order by a.start_date desc nulls last, a.id
   limit 1
$$;

revoke all on function public.appointment_task_home(uuid) from public, anon;

-- ── 4. who the home's overseer is ───────────────────────────────────────────
-- Reverse of public.overseer__my_homes(), and asked THROUGH that function so the home-access rule has exactly one definition. It reads
-- auth.uid(), so each candidate's id is attached as the sign-in claim for the length of her turn and the caller's own claim is put back
-- on both paths. Exactly one overseer -> her id. Nobody, or more than one -> NULL, and the caller makes no task.
create or replace function public.appointment_task_overseer(p_facility uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev_claims text;
  v_prev_sub    text;
  v_found       uuid;
  v_n           int := 0;
  r             record;
begin
  if p_facility is null then return null; end if;

  v_prev_claims := current_setting('request.jwt.claims', true);
  v_prev_sub    := current_setting('request.jwt.claim.sub', true);

  begin
    for r in
      select up.id
        from public.user_profile up
       where coalesce(up.is_active, false)
         and not coalesce(up.exclude_from_task_assignment, false)
         and exists (select 1
                       from public.functional_assignment fa
                      where lower(fa.user_email) = lower(up.email)
                        and public.normalize_role(fa.assigned_role) = 'home_overseer')
       order by up.id
    loop
      perform set_config('request.jwt.claims',
                         json_build_object('sub', r.id, 'role', 'authenticated')::text, true);
      perform set_config('request.jwt.claim.sub', r.id::text, true);
      if p_facility in (select public.overseer__my_homes()) then
        v_n := v_n + 1;
        v_found := r.id;
      end if;
    end loop;
  exception when others then
    perform set_config('request.jwt.claims', coalesce(v_prev_claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(v_prev_sub, ''), true);
    raise;
  end;

  perform set_config('request.jwt.claims', coalesce(v_prev_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_prev_sub, ''), true);

  if v_n = 1 then return v_found; end if;
  return null;
end;
$$;

revoke all on function public.appointment_task_overseer(uuid) from public, anon;

-- ── 5. the one writer of a single appointment task ──────────────────────────
-- Called twice by appointment_task_sync (once per kind). It inserts the task if the pair does not hold it yet, moves the due date /
-- assignee / wording if it does, closes it as approved when the appointment has been recorded completed, and reopens the one this
-- file closed for a cancellation if the appointment is put back. A task the overseer closed herself is left exactly as it is.
--
-- original_due_date is cleared after any due-date move. task_due_date_guard stamps it on any date change to an overseer's task, and
-- v_task_metrics.days_late reads coalesce(original_due_date, due_date) - so without the clear, an appointment the family postponed
-- would read as a late task in the overseer accountability report. Lateness here is measured against the appointment's current date.
create or replace function public.appointment_task_upsert(
  p_appointment     uuid,
  p_kind            text,
  p_assignee        uuid,
  p_by              uuid,
  p_facility        uuid,
  p_resident        uuid,
  p_due             date,
  p_title           text,
  p_desc            text,
  p_ac              text,
  p_close_approved  boolean,
  p_dry_run         boolean
)
returns table (
  action    text,
  task_kind text,
  task_id   uuid,
  due_date  date,
  assignee  uuid,
  detail    text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $up$
declare
  c_src       constant text := 'resident_appointment';
  c_cancelled constant text := 'Closed automatically: the appointment was cancelled.';
  c_done      constant text := 'Closed automatically: the appointment was recorded as completed.';
  v_open      constant text[] := array['pending', 'rework', 'submitted'];
  v_t         public.task;
  v_id        uuid;
  v_detail    text;
begin
  if p_kind not in ('appointment_prep', 'appointment_followup') then
    raise exception 'appointment_task_upsert: unknown kind %', p_kind using errcode = '22023';
  end if;

  select * into v_t
    from public.task tk
   where tk.source_entity_type = c_src and tk.source_entity_id = p_appointment and tk.task_type = p_kind;

  -- ===== nothing there yet =====
  if not found then
    if p_close_approved then
      -- The appointment is already recorded as completed and no task was ever made for it. Nothing to ask for, so nothing is created:
      -- a closed task nobody ever saw would only be noise.
      return query select 'already completed: no task created'::text, p_kind, null::uuid, null::date, null::uuid, c_done;
      return;
    end if;
    if p_dry_run then
      return query select 'would create'::text, p_kind, null::uuid, p_due, p_assignee, null::text;
      return;
    end if;
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             resident_id, facility_id, last_activity_at)
    values (p_title, p_desc, p_ac, p_due, 'normal', 'auto', p_kind,
            p_assignee, p_by, p_assignee, 'pending', c_src, p_appointment,
            p_resident, p_facility, now())
    on conflict do nothing
    returning id into v_id;

    if v_id is null then
      -- Another writer got there first in a concurrent save; the pair already holds this task.
      select tk.id into v_id from public.task tk
       where tk.source_entity_type = c_src and tk.source_entity_id = p_appointment and tk.task_type = p_kind;
      return query select 'skipped: already created'::text, p_kind, v_id, p_due, p_assignee, null::text;
      return;
    end if;

    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_id, 'created', 'pending', null,
            'Created automatically from the resident''s appointment.');
    return query select 'created'::text, p_kind, v_id, p_due, p_assignee, null::text;
    return;
  end if;

  -- ===== it is there and closed =====
  if not (v_t.status = any (v_open)) then
    -- The only close this file undoes is its own "the appointment was cancelled" close.
    if v_t.status = 'cancelled' and coalesce(v_t.review_note, '') = c_cancelled and not p_close_approved then
      if p_dry_run then
        return query select 'would reopen'::text, p_kind, v_t.id, p_due, p_assignee,
                            'the appointment is scheduled again'::text;
        return;
      end if;
      update public.task tk
         set status = 'pending', closed_at = null, reviewed_at = null, review_note = null,
             due_date = p_due, original_due_date = null,
             assigned_to = p_assignee, reviewer_id = p_assignee,
             facility_id = p_facility, resident_id = p_resident,
             title = p_title, description = p_desc, acceptance_criteria = p_ac,
             reminder_stage = null, last_reminder_at = null, last_activity_at = now()
       where tk.id = v_t.id;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_t.id, 'reopened', v_t.status, 'pending', null, 'The appointment is scheduled again.');
      return query select 'reopened'::text, p_kind, v_t.id, p_due, p_assignee, null::text;
      return;
    end if;
    return query select 'already closed: left as it is'::text, p_kind, v_t.id, v_t.due_date, v_t.assigned_to,
                        coalesce(v_t.review_note, v_t.status)::text;
    return;
  end if;

  -- ===== it is there and open: close it, or bring it up to date =====
  if p_close_approved then
    if p_dry_run then
      return query select 'would close as done'::text, p_kind, v_t.id, v_t.due_date, v_t.assigned_to, c_done;
      return;
    end if;
    update public.task tk
       set status = 'approved',
           submitted_at       = coalesce(tk.submitted_at, now()),
           first_submitted_at = coalesce(tk.first_submitted_at, now()),
           reviewed_at        = now(),
           closed_at          = coalesce(tk.closed_at, now()),
           review_note        = c_done,
           last_activity_at   = now()
     where tk.id = v_t.id and tk.status = any (v_open);
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_t.id, 'approved', v_t.status, 'approved', null, c_done);
    return query select 'closed as done'::text, p_kind, v_t.id, v_t.due_date, v_t.assigned_to, c_done;
    return;
  end if;

  v_detail := nullif(concat_ws('; ',
    case when v_t.due_date is distinct from p_due
         then 'due date ' || coalesce(to_char(v_t.due_date, 'FMMon FMDD'), 'none') || ' -> ' || to_char(p_due, 'FMMon FMDD') end,
    case when v_t.assigned_to is distinct from p_assignee then 'moved to the home''s overseer' end,
    case when v_t.title is distinct from p_title or v_t.description is distinct from p_desc then 'details' end), '');

  if v_detail is null then
    return query select 'already up to date'::text, p_kind, v_t.id, v_t.due_date, v_t.assigned_to, null::text;
    return;
  end if;

  if p_dry_run then
    return query select 'would update'::text, p_kind, v_t.id, p_due, p_assignee, v_detail;
    return;
  end if;

  update public.task tk
     set due_date = p_due, assigned_to = p_assignee, reviewer_id = p_assignee,
         facility_id = p_facility, resident_id = p_resident,
         title = p_title, description = p_desc, acceptance_criteria = p_ac,
         last_activity_at = now()
   where tk.id = v_t.id;

  -- Clear the guard's stamp so lateness is counted from the appointment's current date, not the date it was first booked for.
  update public.task tk set original_due_date = null
   where tk.id = v_t.id and tk.original_due_date is not null;

  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (v_t.id, case when v_t.assigned_to is distinct from p_assignee then 'reassigned' else 'edited' end,
          v_t.status, v_t.status, null, 'Updated automatically from the appointment: ' || v_detail || '.');
  return query select 'updated'::text, p_kind, v_t.id, p_due, p_assignee, v_detail;
end;
$up$;

revoke all on function public.appointment_task_upsert(uuid, text, uuid, uuid, uuid, uuid, date, text, text, text, boolean, boolean)
  from public, anon, authenticated;


-- ── 6. the sync: one appointment in, its pair of tasks reconciled ───────────
-- Dry run by default and WRITES NOTHING then; the trigger calls it with p_dry_run => false. It is the only writer of these two task
-- types. It writes task and task_event rows and nothing else: no system_alert, no thread, no message, no e-mail, and no money,
-- payer or billing object.
create or replace function public.appointment_task_sync(
  p_appointment uuid,
  p_dry_run     boolean default true
)
returns table (
  action    text,
  task_kind text,
  task_id   uuid,
  due_date  date,
  assignee  uuid,
  detail    text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_tz        constant text := 'America/Los_Angeles';
  c_prep      constant text := 'appointment_prep';
  c_follow    constant text := 'appointment_followup';
  c_src       constant text := 'resident_appointment';
  -- The note that marks a task THIS function closed because the appointment was cancelled. It is the only close this function will
  -- reopen, so a task the overseer closed herself is never reopened.
  c_cancelled constant text := 'Closed automatically: the appointment was cancelled.';
  v_open      constant text[] := array['pending', 'rework', 'submitted'];

  v_appt      public.resident_transportation;
  v_name      text;
  v_home      uuid;
  v_home_lbl  text;
  v_over      uuid;
  v_by        uuid;
  v_soft      boolean;
  v_why       text;
  v_when      text;
  v_where     text;
  v_prep_due  date;
  v_foll_due  date;
  v_title     text;
  v_desc      text;
  v_ac        text;
  v_id        uuid;
  t           record;
begin
  if p_appointment is null then
    return query select 'no appointment id'::text, null::text, null::uuid, null::date, null::uuid, null::text;
    return;
  end if;

  if not public.appointment_tasks_enabled() then
    return query select 'switch off: nothing to do'::text, null::text, null::uuid, null::date, null::uuid,
                        'overseer_rule appointment_tasks_enabled is false'::text;
    return;
  end if;

  select * into v_appt from public.resident_transportation where id = p_appointment;

  -- ---- the appointment is gone, or no longer qualifies: close whatever is open, create nothing ----
  if not found then
    v_why := 'Closed automatically: the appointment was removed.';
  else
    select trim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
           coalesce(r.is_soft_deleted, false)
      into v_name, v_soft
      from public.resident r
     where r.id = v_appt.resident_id;

    v_home := public.appointment_task_home(v_appt.resident_id);
    v_over := public.appointment_task_overseer(v_home);

    if v_appt.appointment_date is null then
      v_why := 'Closed automatically: the appointment no longer has a date.';
    elsif v_appt.resident_id is null or v_name is null then
      v_why := 'Closed automatically: the appointment is no longer linked to a resident.';
    elsif coalesce(v_soft, false) then
      v_why := 'Closed automatically: the resident record was removed.';
    elsif v_home is null then
      v_why := 'Closed automatically: the resident is no longer placed in a home this covers.';
    elsif v_over is null then
      v_why := 'Closed automatically: this home has no single Administrator Overseer.';
    end if;
  end if;

  if v_why is not null then
    for t in
      select tk.id, tk.task_type, tk.status
        from public.task tk
       where tk.source_entity_type = c_src
         and tk.source_entity_id = p_appointment
         and tk.task_type in (c_prep, c_follow)
         and tk.status = any (v_open)
       order by tk.task_type
    loop
      if p_dry_run then
        return query select 'would close'::text, t.task_type, t.id, null::date, null::uuid, v_why;
      else
        update public.task tk
           set status = 'cancelled', closed_at = coalesce(tk.closed_at, now()),
               review_note = v_why, last_activity_at = now()
         where tk.id = t.id and tk.status = any (v_open);
        if found then
          insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
          values (t.id, 'cancelled', t.status, 'cancelled', null, v_why);
          return query select 'closed'::text, t.task_type, t.id, null::date, null::uuid, v_why;
        end if;
      end if;
    end loop;
    return query select 'not eligible: no task'::text, null::text, null::uuid, null::date, null::uuid, v_why;
    return;
  end if;

  -- ---- eligible: build the two tasks ----
  v_by := public.recurring_task_platform_owner();

  select coalesce('#' || nullif(btrim(f.home_number), '') || ' ', '')
         || coalesce(nullif(btrim(f.display_name), ''),
                     nullif(btrim(regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '')), ''), 'Home')
    into v_home_lbl
    from public.facility f where f.id = v_home;

  v_when  := to_char(v_appt.appointment_date, 'FMDy FMMon FMDD, YYYY')
             || coalesce(' at ' || nullif(btrim(v_appt.appointment_time), ''), '');
  -- Destination only. The appointment's purpose, PCP note and free-text notes are deliberately NOT copied into a task: they can hold
  -- clinical detail, and she has the whole appointment on the resident's PCP & Transportation tab.
  v_where := nullif(btrim(coalesce(v_appt.destination, '')), '');

  v_prep_due := v_appt.appointment_date - 1;
  v_foll_due := v_appt.appointment_date + 1;

  -- ===== the day before: get ready =====
  v_title := 'Get ready for the appointment - ' || v_name || ', ' || to_char(v_appt.appointment_date, 'FMMon FMDD');
  v_desc  := v_name || ' has an appointment ' || v_when || '.' || E'\n'
             || 'Home: ' || coalesce(v_home_lbl, 'not known') || E'\n'
             || coalesce('Where: ' || v_where || E'\n', '')
             || E'\n'
             || 'Get it ready today: transport confirmed, any paperwork in hand, and whoever is on shift knows the time and place.'
             || E'\n' || 'Open the resident''s PCP & Transportation tab for the full details.';
  v_ac    := 'The appointment is ready to go: transport is confirmed and whoever is taking ' || v_name
             || ' knows the time and place.';

  if v_appt.status = 'cancelled' then
    -- The appointment was called off. There is nothing to get ready for, so this one closes; the day-after task stays open below.
    for t in
      select tk.id, tk.status from public.task tk
       where tk.source_entity_type = c_src and tk.source_entity_id = p_appointment
         and tk.task_type = c_prep and tk.status = any (v_open)
    loop
      if p_dry_run then
        return query select 'would close'::text, c_prep, t.id, null::date, null::uuid, c_cancelled;
      else
        update public.task tk set status = 'cancelled', closed_at = coalesce(tk.closed_at, now()),
               review_note = c_cancelled, last_activity_at = now()
         where tk.id = t.id and tk.status = any (v_open);
        if found then
          insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
          values (t.id, 'cancelled', t.status, 'cancelled', null, c_cancelled);
          return query select 'closed'::text, c_prep, t.id, null::date, null::uuid, c_cancelled;
        end if;
      end if;
    end loop;
    if not exists (select 1 from public.task tk where tk.source_entity_type = c_src
                     and tk.source_entity_id = p_appointment and tk.task_type = c_prep) then
      return query select 'cancelled appointment: no get-ready task'::text, c_prep, null::uuid, null::date, null::uuid, c_cancelled;
    end if;
  else
    return query select * from public.appointment_task_upsert(
      p_appointment, c_prep, v_over, v_by, v_home, v_appt.resident_id, v_prep_due, v_title, v_desc, v_ac, false, p_dry_run);
  end if;

  -- ===== the day after: record the outcome =====
  v_title := 'Mark the appointment completed or canceled - ' || v_name || ', ' || to_char(v_appt.appointment_date, 'FMMon FMDD');
  v_desc  := case when v_appt.status = 'cancelled'
                  then 'This appointment was marked CANCELLED in the CRM.' || E'\n'
                  else '' end
             || v_name || '''s appointment was ' || v_when || '.' || E'\n'
             || 'Home: ' || coalesce(v_home_lbl, 'not known') || E'\n'
             || coalesce('Where: ' || v_where || E'\n', '')
             || E'\n'
             || case when v_appt.status = 'cancelled'
                     then 'Record what happened and anything the home still has to do about it, then mark this task done.'
                     else 'Open the resident''s PCP & Transportation tab and set this appointment to Completed or Cancelled, then mark this task done.' end;
  v_ac    := 'The appointment is recorded as Completed or Cancelled on ' || v_name || '''s PCP & Transportation tab.';

  return query select * from public.appointment_task_upsert(
    p_appointment, c_follow, v_over, v_by, v_home, v_appt.resident_id, v_foll_due, v_title, v_desc, v_ac,
    v_appt.status = 'completed', p_dry_run);
end;
$fn$;

revoke all on function public.appointment_task_sync(uuid, boolean) from public, anon, authenticated;

-- ── 7. the trigger: react to the appointment itself ─────────────────────────
-- AFTER INSERT / UPDATE / DELETE on resident_transportation. The whole sync sits inside an exception handler that raises a WARNING
-- and returns, so a fault in here can NEVER stop the Transportation tab from saving an appointment (the same rule
-- trg_placement_payout_lead follows). With the switch off, appointment_task_sync returns before it reads or writes anything.
--
-- Nothing else on that table is touched: the five existing triggers (transport_ride_before_write, the two paid locks, the payout
-- guard and the PNI sync) keep their names, their order and their bodies.
create or replace function public.appointment_task_from_appointment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $tg$
declare
  v_id uuid := case when tg_op = 'DELETE' then old.id else new.id end;
begin
  if tg_op = 'UPDATE'
     and new.appointment_date is not distinct from old.appointment_date
     and new.status           is not distinct from old.status
     and new.resident_id      is not distinct from old.resident_id
     and new.destination      is not distinct from old.destination
     and new.appointment_time is not distinct from old.appointment_time then
    -- Nothing a task depends on changed (a PCS tick, a payer answer, a note). Do not touch the tasks.
    return null;
  end if;

  begin
    perform public.appointment_task_sync(v_id, false);
  exception when others then
    raise warning 'appointment_task_from_appointment: appointment % left its tasks unchanged (%: %)', v_id, sqlstate, sqlerrm;
  end;
  return null;
end;
$tg$;

revoke all on function public.appointment_task_from_appointment() from public, anon;

drop trigger if exists trg_appointment_overseer_tasks on public.resident_transportation;
create trigger trg_appointment_overseer_tasks
  after insert or update or delete on public.resident_transportation
  for each row execute function public.appointment_task_from_appointment();

-- ── 8. turning it on (the owner, by hand, and only after the sweep is deployed) ──
-- 1. deploy supabase/functions/task-reminder-sweep (it is hand-deployed) so 'appointment_prep' and 'appointment_followup' are in its
--    SKIP_SWEEP_TASK_TYPES set. Until then every one of these tasks is e-mailed on its due date and every second day after it.
-- 2. decide what should happen at the 15 active main homes that have no Administrator Overseer (reported with the pull request).
-- 3. then, on the owner's written yes:
--      update public.overseer_rule set value = 'true'::jsonb, updated_at = now() where key = 'appointment_tasks_enabled';
--    and check one appointment first:
--      select * from public.appointment_task_sync('<an appointment id>');   -- dry run, writes nothing
