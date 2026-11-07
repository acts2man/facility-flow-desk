-- ════════════════════════════════════════════════════════════════════════════
-- Recurring Tasks — templates, work days / holidays, the daily generator.
--
-- Adds (nothing existing is changed):
--   • public.holidays                    editable list; work day = Mon–Fri not in it
--   • public.recurring_task_template     one row per recurring task
--   • public.recurring_task_occurrence   one row per template per creation day
--   • public.recurring_task_miss         locked record of missed / skipped / merged days
--   • public.recurring_task_copy         locked: who the schedule gave each copy to
--   • public.recurring_task_missed       view over recurring_task_miss
--   • task rows: task_type 'recurring_task', source 'auto'
--   • guard trigger: recurring_task rows are created, re-linked and deleted
--     only by these functions; non-managers cannot change a copy's due date,
--     assignee (active Operations token holder excepted) or reviewer, cannot
--     cancel it, submit it only when it has a reviewer, and approve it only
--     as assignee (no reviewer) or as reviewer after submit (section 5)
--   • resolve_alert_tasks() skips recurring copies (section 11b; one added
--     condition, every other task type unchanged)
--   • trigger trg_task_close_recurring_task_siblings (shared mode: first to
--     finish clears all; same pattern as trg_task_close_birthday_report_siblings)
--   • cron 'recurring-tasks-daily' registered INACTIVE. Turn on only with the
--     owner's OK:
--       select cron.alter_job((select jobid from cron.job where jobname = 'recurring-tasks-daily'), active := true);
--   • 13 seed templates, all PAUSED.
-- No existing cron job, trigger, policy or constraint is changed.
-- The reminder sweep (edge function task-reminder-sweep, deployed by hand) has
-- its own change for recurring tasks; see docs/RECURRING_TASKS.md.
--
-- RECIPIENTS BY ROLE use the rule of public._has_functional_role():
-- normalize_role(functional_assignment.assigned_role) = role ("main role"), or
-- the role is in additional_roles ("backup"). _has_functional_role answers only
-- for auth.uid(), so recurring_task_recipients() applies the same rule to every
-- active login. include_backups = false keeps main-role holders only. Logins
-- flagged exclude_from_task_assignment are skipped for role recipients.
-- user_profile.department / departments are NOT used. A template that resolves
-- to nobody goes to the platform owner (earliest active app_manager) with a
-- routing_warning event; it is never dropped.
--
-- REVIEWER: reviewer_id is the template's reviewer, or NULL. With no reviewer,
-- "Mark done" on the Tasks page closes the task (status 'approved').
-- acceptance_criteria = the instructions only (the Tasks page prints "Done when:").
--
-- DAILY (cadence work_day) copies do not pile up. When the generator runs a
-- daily template, every still-open (pending / rework) copy of it whose DUE DATE
-- has passed is cancelled:
--   • held by a current recipient, or hand-moved away from the person the
--     schedule gave it to who is still a recipient → review_note 'Not
--     completed — replaced by today''s task', task_event 'superseded', and ONE
--     row per template per day in recurring_task_miss (kind 'not_completed',
--     listing who it was assigned to) — the only kind that counts as a miss;
--   • otherwise (the template's recipient changed) → review_note 'Not
--     completed — recipient changed', task_event 'cancelled', not counted.
-- A PAUSED or ENDED daily template's overdue copies are cancelled on the next
-- work day ('Template paused' / 'Template ended'), not counted.
-- Weekly and monthly copies are never superseded.
-- A day the generator skips because the template already has a task due that
-- day is recorded, not only in the run output: daily → 'skipped_day'; weekly /
-- monthly pushed together by a holiday → 'merged_holiday' ("merged with the
-- holiday-moved task"). Neither is a miss.
-- recurring_task_miss / recurring_task_copy have no write grant to anon,
-- authenticated or service_role: only these functions write them.
--
-- UNIQUENESS: one occurrence per template per creation day AND per due date;
-- one task per occurrence per assignee (= template + due date + assignee).
--
-- Dates are Pacific: (now() at time zone 'America/Los_Angeles')::date.
-- Proof: supabase/tests/recurring_tasks/01_dry_run_rollback_test.sql
-- Client twin (canManageRecurringTasks / RECURRING_TASK_MANAGER_ROLES) will be
-- src/lib/recurringTasks.js, added with the management screen.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. Who may manage templates and holidays ────────────────────────────────
-- Primary functional role executive_director or app_manager (active login).
-- Client twin: canManageRecurringTasks() / RECURRING_TASK_MANAGER_ROLES in
-- src/lib/recurringTasks.js (added with the management screen).
create or replace function public.can_manage_recurring_tasks()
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
       and coalesce(up.is_active, false)
       and fa.assigned_role in ('executive_director', 'app_manager')
  );
$$;

revoke all on function public.can_manage_recurring_tasks() from public, anon;
grant execute on function public.can_manage_recurring_tasks() to authenticated, service_role;

-- ── 2. Holidays and work days ───────────────────────────────────────────────
create table if not exists public.holidays (
  holiday_date date primary key,
  name         text not null check (length(btrim(name)) between 1 and 100),
  created_at   timestamptz not null default now(),
  created_by   uuid references public.user_profile(id)
);

alter table public.holidays enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'holidays' and policyname = 'holidays_select') then
    create policy holidays_select on public.holidays for select to authenticated using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'holidays' and policyname = 'holidays_insert') then
    create policy holidays_insert on public.holidays for insert to authenticated
      with check (public.can_manage_recurring_tasks());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'holidays' and policyname = 'holidays_update') then
    create policy holidays_update on public.holidays for update to authenticated
      using (public.can_manage_recurring_tasks()) with check (public.can_manage_recurring_tasks());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'holidays' and policyname = 'holidays_delete') then
    create policy holidays_delete on public.holidays for delete to authenticated
      using (public.can_manage_recurring_tasks());
  end if;
end $$;

revoke all on public.holidays from public, anon, authenticated;
grant select, insert, update, delete on public.holidays to authenticated;

create or replace function public.holidays_stamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by := auth.uid();
  else
    new.created_at := old.created_at;
    new.created_by := old.created_by;
  end if;
  new.name := btrim(new.name);
  return new;
end;
$$;

create or replace trigger trg_holidays_stamp
  before insert or update on public.holidays
  for each row execute function public.holidays_stamp();

insert into public.holidays (holiday_date, name) values
  ('2026-01-01', 'New Year''s Day'),
  ('2026-07-04', 'Independence Day'),
  ('2026-11-26', 'Thanksgiving Day'),
  ('2026-11-27', 'Day after Thanksgiving'),
  ('2026-12-25', 'Christmas Day'),
  ('2027-01-01', 'New Year''s Day'),
  ('2027-07-04', 'Independence Day'),
  ('2027-11-25', 'Thanksgiving Day'),
  ('2027-11-26', 'Day after Thanksgiving'),
  ('2027-12-25', 'Christmas Day')
on conflict (holiday_date) do nothing;

-- Mon–Fri and not in public.holidays. A holiday on a weekend changes nothing.
-- (Separate from add_business_days / is_us_federal_banking_holiday, which serve
-- banking dates; these serve office work days only.)
create or replace function public.is_work_day(p_date date)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select extract(isodow from p_date) < 6
     and not exists (select 1 from public.holidays h where h.holiday_date = p_date);
$$;

create or replace function public.next_work_day_on_or_after(p_date date)
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  d date := p_date;
begin
  while not public.is_work_day(d) loop
    d := d + 1;
  end loop;
  return d;
end;
$$;

-- p_n work days after p_date (p_n = 0 → p_date itself).
create or replace function public.add_work_days(p_date date, p_n int)
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  d date := p_date;
  k int  := 0;
begin
  if p_n > 366 then
    raise exception 'add_work_days: at most 366 work days' using errcode = '22023';
  end if;
  while k < greatest(coalesce(p_n, 0), 0) loop
    d := d + 1;
    if public.is_work_day(d) then
      k := k + 1;
    end if;
  end loop;
  return d;
end;
$$;

revoke all on function public.is_work_day(date) from public, anon;
revoke all on function public.next_work_day_on_or_after(date) from public, anon;
revoke all on function public.add_work_days(date, int) from public, anon;
grant execute on function public.is_work_day(date) to authenticated;
grant execute on function public.next_work_day_on_or_after(date) to authenticated;
grant execute on function public.add_work_days(date, int) to authenticated;

-- ── 3. Templates ────────────────────────────────────────────────────────────
-- cadence:
--   work_day                every work day
--   weekly                  on weekday (1 = Mon … 5 = Fri); a holiday moves it
--                           to the next work day
--   monthly_first_work_day  first work day of the month
--   monthly_day             on month_day (capped at the month's last day); a
--                           non-work day moves it to the next work day
-- non_work_day_rule (weekly / monthly_day only): when the cadence date is not a
--   work day, create the task on the 'next' work day (default) or on the
--   'previous' business day (e.g. the 14th on a Saturday → Friday the 13th;
--   Jan 1 2027, a holiday → Thu Dec 31 2026). Ignored for work_day and
--   monthly_first_work_day.
-- due_rule:
--   work_days    due_work_days work days later (0 = the same day)
--   end_of_week  the last work day of that Monday–Friday week, on or after the
--                creation day (e.g. Wed Nov 25 2026 in Thanksgiving week);
--                not allowed on daily templates
-- mode: shared = each recipient gets a copy, first to finish clears all;
--       each   = each recipient must finish their own copy.
create table if not exists public.recurring_task_template (
  id                uuid primary key default gen_random_uuid(),
  title             text not null check (length(btrim(title)) between 1 and 200),
  instructions      text not null check (length(btrim(instructions)) between 1 and 4000),
  recipient_kind    text not null check (recipient_kind in ('person', 'role')),
  recipient_user_id uuid references public.user_profile(id),
  recipient_role    text,
  include_backups   boolean not null default true,
  mode              text not null default 'shared' check (mode in ('shared', 'each')),
  cadence           text not null check (cadence in ('work_day', 'weekly', 'monthly_first_work_day', 'monthly_day')),
  weekday           int,
  month_day         int,
  due_work_days     int not null default 0 check (due_work_days between 0 and 30),
  due_rule          text not null default 'work_days' check (due_rule in ('work_days', 'end_of_week')),
  non_work_day_rule text not null default 'next' check (non_work_day_rule in ('next', 'previous')),
  start_date        date not null default ((now() at time zone 'America/Los_Angeles')::date),
  end_date          date,
  reviewer_id       uuid references public.user_profile(id),
  task_department   text check (task_department is null or task_department in ('resident_services', 'accounting', 'office')),
  priority          text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  is_paused         boolean not null default true,
  last_created_date date,
  created_at        timestamptz not null default now(),
  created_by        uuid references public.user_profile(id),
  updated_at        timestamptz not null default now(),
  updated_by        uuid references public.user_profile(id),
  constraint recurring_task_template_recipient_check check (
    (recipient_kind = 'person' and recipient_user_id is not null and recipient_role is null)
    or (recipient_kind = 'role' and recipient_user_id is null
        and recipient_role is not null and length(btrim(recipient_role)) > 0)
  ),
  constraint recurring_task_template_cadence_fields_check check (
    case cadence
      when 'weekly'      then weekday between 1 and 5 and month_day is null
      when 'monthly_day' then month_day between 1 and 31 and weekday is null
      else weekday is null and month_day is null
    end
  ),
  constraint recurring_task_template_end_check check (end_date is null or end_date >= start_date),
  constraint recurring_task_template_due_rule_check check (due_rule = 'work_days' or due_work_days = 0),
  constraint recurring_task_template_cadence_due_rule_check check (cadence <> 'work_day' or due_rule = 'work_days')
);

alter table public.recurring_task_template enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recurring_task_template' and policyname = 'recurring_task_template_select') then
    create policy recurring_task_template_select on public.recurring_task_template for select to authenticated
      using (public.can_manage_recurring_tasks());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recurring_task_template' and policyname = 'recurring_task_template_insert') then
    create policy recurring_task_template_insert on public.recurring_task_template for insert to authenticated
      with check (public.can_manage_recurring_tasks());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recurring_task_template' and policyname = 'recurring_task_template_update') then
    create policy recurring_task_template_update on public.recurring_task_template for update to authenticated
      using (public.can_manage_recurring_tasks()) with check (public.can_manage_recurring_tasks());
  end if;
end $$;
-- No delete: pause a template or give it an end date (its tasks keep their history).

revoke all on public.recurring_task_template from public, anon, authenticated;
grant select, insert, update on public.recurring_task_template to authenticated;

-- Who/when stamps are server-side; last_created_date is written only by the
-- generator (a signed-in user's value is ignored).
create or replace function public.recurring_task_template_stamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by := coalesce(auth.uid(), new.created_by);
    if auth.uid() is not null then
      new.last_created_date := null;
    end if;
  else
    new.created_at := old.created_at;
    new.created_by := old.created_by;
    if auth.uid() is not null then
      new.last_created_date := old.last_created_date;
    end if;
  end if;
  new.title := btrim(new.title);
  new.instructions := btrim(new.instructions);
  new.recipient_role := nullif(btrim(new.recipient_role), '');
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end;
$$;

create or replace trigger trg_recurring_task_template_stamp
  before insert or update on public.recurring_task_template
  for each row execute function public.recurring_task_template_stamp();

-- ── 4. Occurrences ──────────────────────────────────────────────────────────
-- One per template per creation day (id = md5('recurring_task:' || template_id
-- || ':' || occurrence_date)) and, separately, one per template per due date.
-- id is every copy's task.source_entity_id: the sibling-close key, and with
-- assigned_to the per-assignee uniqueness key.
create table if not exists public.recurring_task_occurrence (
  id              uuid primary key,
  template_id     uuid not null references public.recurring_task_template(id),
  occurrence_date date not null,
  due_date        date not null,
  created_at      timestamptz not null default now(),
  constraint recurring_task_occurrence_day_unique unique (template_id, occurrence_date),
  constraint recurring_task_occurrence_due_unique unique (template_id, due_date)
);

alter table public.recurring_task_occurrence enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recurring_task_occurrence' and policyname = 'recurring_task_occurrence_select') then
    create policy recurring_task_occurrence_select on public.recurring_task_occurrence for select to authenticated
      using (public.can_manage_recurring_tasks());
  end if;
end $$;

revoke all on public.recurring_task_occurrence from public, anon, authenticated;
grant select on public.recurring_task_occurrence to authenticated;

create unique index if not exists task_recurring_task_unique
  on public.task (source_entity_id, assigned_to)
  where task_type = 'recurring_task';

-- ── 5. Guard: recurring_task rows belong to these functions ─────────────────
-- Same shape as task_permit_item_guard. The schedule's own functions set the
-- transaction flag app.recurring_task_rpc = 'on' around their task writes and
-- then RESTORE the previous value (not 'off', so a nested sibling-close cannot
-- switch it off under an outer one), so their writes pass. A function-level
-- SET clause would be cleaner but cannot be created by the non-superuser
-- deploy role (42501 on live). Everyone else, on a recurring_task row:
--   • cannot INSERT or DELETE it (cancel, don't delete);
--   • cannot re-type or re-link it, in either direction;
-- and, unless an executive director / app manager (can_manage_recurring_tasks()):
--   • cannot change its due date;
--   • cannot change its assignee — except the ACTIVE Operations token holder
--     (CLAUDE.md: only executive_director, app_manager or the operations token
--     may change task.assigned_to);
--   • cannot change its reviewer;
--   • cannot cancel it (a cancelled copy is never superseded, so its miss
--     would disappear);
--   • can submit it only when it already has a reviewer that is not being
--     changed;
--   • can approve it only (i) as its assignee (before the change) when it has
--     no reviewer or the reviewer is the assignee (Mark done; a 'submitted'
--     that self-approves under Rule 1 counts as approving), or (ii) as its
--     reviewer once it has been submitted;
--   • cannot reopen a cancelled or approved copy.
-- Every other change follows the normal task rules (send back, question,
-- snooze, acknowledge, title / priority edits, and the reminder sweep's own
-- reminder / escalation fields). The role checks run only when one of the
-- fields above changes, so the sweep never reaches them.
create or replace function public.task_recurring_task_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_rpc boolean := coalesce(current_setting('app.recurring_task_rpc', true), '') = 'on';
  v_uid uuid;
begin
  if v_rpc then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'INSERT' then
    raise exception 'Recurring tasks are created by the recurring task schedule, not by hand.'
      using errcode = '42501';
  elsif tg_op = 'DELETE' then
    raise exception 'A recurring task cannot be deleted; cancel it instead.' using errcode = '42501';
  end if;

  -- UPDATE
  if new.task_type is distinct from old.task_type
     or new.source_entity_type is distinct from old.source_entity_type
     or new.source_entity_id is distinct from old.source_entity_id then
    raise exception 'A recurring task cannot be re-typed or re-linked.' using errcode = '42501';
  end if;

  -- Nothing protected changes → no role check at all.
  if new.due_date is not distinct from old.due_date
     and new.assigned_to is not distinct from old.assigned_to
     and new.reviewer_id is not distinct from old.reviewer_id
     and new.status is not distinct from old.status then
    return new;
  end if;

  if public.can_manage_recurring_tasks() then
    return new;
  end if;

  v_uid := auth.uid();

  if new.due_date is distinct from old.due_date then
    raise exception 'Only an executive director or app manager can change a recurring task''s due date.'
      using errcode = '42501';
  end if;

  if new.assigned_to is distinct from old.assigned_to
     and not (public._has_functional_role(array['operations'])
              and exists (select 1 from public.user_profile up
                           where up.id = v_uid and coalesce(up.is_active, false))) then
    raise exception 'Only an executive director, app manager or Operations can change a recurring task''s assignee.'
      using errcode = '42501';
  end if;

  if new.reviewer_id is distinct from old.reviewer_id then
    raise exception 'Only an executive director or app manager can change a recurring task''s reviewer.'
      using errcode = '42501';
  end if;

  if new.status is distinct from old.status then
    -- A closed copy stays closed (a superseded / missed copy must not be
    -- turned into "done"); reopening is a manager action, as in the Tasks page.
    if old.status in ('cancelled', 'approved') then
      raise exception 'Only an executive director or app manager can reopen a closed recurring task.'
        using errcode = '42501';
    elsif new.status = 'cancelled' then
      raise exception 'Only an executive director or app manager can cancel a recurring task.'
        using errcode = '42501';
    elsif new.status = 'submitted' and old.reviewer_id is null then
      raise exception 'A recurring task can be submitted for review only when it already has a reviewer; with no reviewer, use Mark done.'
        using errcode = '42501';
    elsif (new.status = 'approved'
           -- 'submitted' with reviewer = assignee becomes 'approved' in
           -- task_sync_completed_flag (Rule 1), so it is held to the same rule
           or (new.status = 'submitted' and new.reviewer_id = new.assigned_to))
          and not (   (v_uid = old.assigned_to and new.assigned_to is not distinct from old.assigned_to
                       and (old.reviewer_id is null or old.reviewer_id = old.assigned_to))
                   or (new.status = 'approved' and v_uid = old.reviewer_id and old.status = 'submitted')) then
      raise exception 'A recurring task is closed by its assignee (Mark done, when it has no reviewer) or by its reviewer after it is submitted.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create or replace trigger trg_task_recurring_task_guard_ins
  before insert on public.task
  for each row when (new.task_type = 'recurring_task')
  execute function public.task_recurring_task_guard();

create or replace trigger trg_task_recurring_task_guard_upd
  before update on public.task
  for each row when (old.task_type = 'recurring_task' or new.task_type = 'recurring_task')
  execute function public.task_recurring_task_guard();

create or replace trigger trg_task_recurring_task_guard_del
  before delete on public.task
  for each row when (old.task_type = 'recurring_task')
  execute function public.task_recurring_task_guard();

-- ── 5b. Misses and copies (locked) ──────────────────────────────────────────
-- recurring_task_miss, one row per template per creation day per kind:
--   not_completed  : the day's copies were replaced unfinished — this is the
--                    only kind that counts as a miss; assignee_ids /
--                    assignee_names = who it was assigned to (shared mode
--                    counts once, not per person);
--   skipped_day    : a daily template's task was not created that day because
--                    another day's task was already due that day (logged);
--   merged_holiday : a weekly / monthly task was not created because a
--                    holiday-moved task of the same template already falls due
--                    that day (logged, not a miss).
-- recurring_task_copy: who the SCHEDULE (generator or Reassign) gave each copy
-- to, so a hand-move on the Tasks page does not erase that person's miss.
-- Both: RLS on; no write grant to anon, authenticated or service_role, so rows
-- are written only by the SECURITY DEFINER functions below (owner postgres).
create table if not exists public.recurring_task_miss (
  id              uuid primary key default gen_random_uuid(),
  template_id     uuid not null references public.recurring_task_template(id),
  occurrence_id   uuid references public.recurring_task_occurrence(id),
  task_date       date not null,
  kind            text not null check (kind in ('not_completed', 'skipped_day', 'merged_holiday')),
  assignee_ids    uuid[] not null default '{}',
  assignee_names  text[] not null default '{}',
  detail          text,
  recorded_at     timestamptz not null default now(),
  constraint recurring_task_miss_unique unique (template_id, task_date, kind)
);

alter table public.recurring_task_miss enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recurring_task_miss' and policyname = 'recurring_task_miss_select') then
    create policy recurring_task_miss_select on public.recurring_task_miss for select to authenticated
      using (public.can_manage_recurring_tasks());
  end if;
end $$;

revoke all on public.recurring_task_miss from public, anon, authenticated, service_role;
grant select on public.recurring_task_miss to authenticated, service_role;

create table if not exists public.recurring_task_copy (
  task_id           uuid primary key references public.task(id),
  occurrence_id     uuid not null references public.recurring_task_occurrence(id),
  schedule_assignee uuid not null references public.user_profile(id),
  created_at        timestamptz not null default now()
);

alter table public.recurring_task_copy enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recurring_task_copy' and policyname = 'recurring_task_copy_select') then
    create policy recurring_task_copy_select on public.recurring_task_copy for select to authenticated
      using (public.can_manage_recurring_tasks());
  end if;
end $$;

revoke all on public.recurring_task_copy from public, anon, authenticated, service_role;
grant select on public.recurring_task_copy to authenticated, service_role;

-- Add assignees to a day's not_completed row (or create it). Merging, not
-- "do nothing", so a copy superseded in a later run than its siblings of the
-- same day is not dropped.
create or replace function public.recurring_task_record_miss(
  p_template_id uuid, p_occurrence_id uuid, p_date date, p_ids uuid[], p_names text[], p_detail text)
returns void
language sql
volatile
security definer
set search_path = public, pg_temp
as $$
  insert into public.recurring_task_miss (template_id, occurrence_id, task_date, kind, assignee_ids, assignee_names, detail)
  values (p_template_id, p_occurrence_id, p_date, 'not_completed', p_ids, p_names, p_detail)
  on conflict (template_id, task_date, kind) do update
     set assignee_ids   = array(select distinct u from unnest(recurring_task_miss.assignee_ids || excluded.assignee_ids) u order by 1),
         assignee_names = array(select distinct n from unnest(recurring_task_miss.assignee_names || excluded.assignee_names) n order by 1);
$$;

revoke all on function public.recurring_task_record_miss(uuid, uuid, date, uuid[], text[], text) from public, anon, authenticated, service_role;

-- ── 6. Recipients ───────────────────────────────────────────────────────────
create or replace function public.recurring_task_recipients(p_template_id uuid)
returns table (user_id uuid, email text, full_name text, reason text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with t as (
    select * from public.recurring_task_template where id = p_template_id
  ),
  cand as (
    select up.id, lower(up.email) as email,
           nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), '') as full_name,
           'named person'::text as reason, 0 as rank
      from t
      join public.user_profile up on up.id = t.recipient_user_id
     where t.recipient_kind = 'person'
       and coalesce(up.is_active, false)
    union all
    select up.id, lower(up.email),
           nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), ''),
           case when public.normalize_role(fa.assigned_role) = public.normalize_role(t.recipient_role)
                then 'main role'
                else 'backup (additional role)' end,
           case when public.normalize_role(fa.assigned_role) = public.normalize_role(t.recipient_role)
                then 0 else 1 end
      from t
      join public.functional_assignment fa on true
      join public.user_profile up on lower(up.email) = lower(fa.user_email)
     where t.recipient_kind = 'role'
       and coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and (
         public.normalize_role(fa.assigned_role) = public.normalize_role(t.recipient_role)
         or (t.include_backups and exists (
               select 1
                 from jsonb_array_elements_text(coalesce(fa.additional_roles, '[]'::jsonb)) ar
                where public.normalize_role(ar) = public.normalize_role(t.recipient_role)))
       )
  )
  select distinct on (c.id) c.id, c.email, coalesce(c.full_name, c.email), c.reason
    from cand c
   order by c.id, c.rank;
$$;

revoke all on function public.recurring_task_recipients(uuid) from public, anon, authenticated, service_role;

create or replace function public.recurring_task_platform_owner()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select up.id
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where fa.assigned_role = 'app_manager' and coalesce(up.is_active, false)
   order by up.created_at
   limit 1;
$$;

revoke all on function public.recurring_task_platform_owner() from public, anon, authenticated, service_role;

create or replace function public.recurring_task_person_name(p_user uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(nullif(btrim(btrim(coalesce(first_name, '')) || ' ' || btrim(coalesce(last_name, ''))), ''), lower(email))
    from public.user_profile where id = p_user;
$$;

revoke all on function public.recurring_task_person_name(uuid) from public, anon, authenticated, service_role;

-- ── 7. Cadence ──────────────────────────────────────────────────────────────
create or replace function public.prev_work_day_on_or_before(p_date date)
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  d date := p_date;
begin
  while not public.is_work_day(d) loop
    d := d - 1;
  end loop;
  return d;
end;
$$;

revoke all on function public.prev_work_day_on_or_before(date) from public, anon;
grant execute on function public.prev_work_day_on_or_before(date) to authenticated;

-- The day a cadence date t is actually used: itself on a work day, else the
-- next work day ('next') or the previous business day ('previous').
create or replace function public.recurring_task_shift(p_date date, p_rule text)
returns date
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case when p_rule = 'previous' then public.prev_work_day_on_or_before(p_date)
              else public.next_work_day_on_or_after(p_date) end;
$$;

revoke all on function public.recurring_task_shift(date, text) from public, anon, authenticated, service_role;

create or replace function public.recurring_task_occurs_on(
  p_cadence text, p_weekday int, p_month_day int, p_date date, p_rule text default 'next')
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  t  date;
  m  date;
  t0 date;
begin
  if not public.is_work_day(p_date) then
    return false;
  end if;

  if p_cadence = 'work_day' then
    return true;

  elsif p_cadence = 'weekly' then
    -- The chosen weekday on/after p_date (t0) and the week before it: a
    -- 'next' shift can only move a date forward onto p_date, a 'previous'
    -- shift only backward, and never by a whole week.
    t0 := p_date + ((p_weekday - extract(isodow from p_date)::int + 7) % 7);
    foreach t in array array[t0 - 7, t0] loop
      if public.recurring_task_shift(t, p_rule) = p_date then
        return true;
      end if;
    end loop;
    return false;

  elsif p_cadence = 'monthly_first_work_day' then
    return public.next_work_day_on_or_after(date_trunc('month', p_date)::date) = p_date;

  elsif p_cadence = 'monthly_day' then
    -- Last, this and next month's target (a shift can cross a month end,
    -- e.g. Jan 1 2027 → Thu Dec 31 2026 with 'previous').
    foreach m in array array[(date_trunc('month', p_date) - interval '1 month')::date,
                             date_trunc('month', p_date)::date,
                             (date_trunc('month', p_date) + interval '1 month')::date] loop
      t := m + (least(p_month_day,
                      extract(day from (m + interval '1 month' - interval '1 day'))::int) - 1);
      if public.recurring_task_shift(t, p_rule) = p_date then
        return true;
      end if;
    end loop;
    return false;
  end if;

  return false;
end;
$$;

revoke all on function public.recurring_task_occurs_on(text, int, int, date, text) from public, anon, authenticated, service_role;

-- Due date for a copy created on p_date.
create or replace function public.recurring_task_due_date(p_due_rule text, p_due_work_days int, p_date date)
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  f date;
begin
  if p_due_rule = 'end_of_week' then
    -- Friday of p_date's week, walked back to the last work day; never before p_date.
    f := p_date + greatest(5 - extract(isodow from p_date)::int, 0);
    while f > p_date and not public.is_work_day(f) loop
      f := f - 1;
    end loop;
    return f;
  end if;
  return public.add_work_days(p_date, p_due_work_days);
end;
$$;

revoke all on function public.recurring_task_due_date(text, int, date) from public, anon, authenticated, service_role;

-- ── 8. Insert one copy (task + created event + task_assigned alert) ─────────
-- Returns NULL when the uniqueness index already holds this copy.
create or replace function public.recurring_task_insert_copy(
  p_template      public.recurring_task_template,
  p_occurrence_id uuid,
  p_due           date,
  p_assignee      uuid,
  p_detail        text,
  p_fallback      boolean)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_task uuid;
  v_ac   text := btrim(p_template.instructions);
  v_prev text := current_setting('app.recurring_task_rpc', true);
begin
  perform set_config('app.recurring_task_rpc', 'on', true);   -- let the guard pass this insert
  begin
    insert into public.task (
      task_type, source, source_entity_type, source_entity_id,
      title, description, acceptance_criteria, department,
      due_date, status, priority, assigned_to, assigned_by, reviewer_id, last_activity_at)
    values (
      'recurring_task', 'auto', 'recurring_task_occurrence', p_occurrence_id,
      btrim(p_template.title), v_ac, v_ac, p_template.task_department,
      p_due, 'pending', p_template.priority, p_assignee,
      coalesce(p_template.created_by, public.recurring_task_platform_owner()),
      p_template.reviewer_id, now())
    returning id into v_task;
  exception when unique_violation then
    perform set_config('app.recurring_task_rpc', coalesce(v_prev, ''), true);
    return null;
  end;
  perform set_config('app.recurring_task_rpc', coalesce(v_prev, ''), true);   -- restore, never just 'off'

  insert into public.recurring_task_copy (task_id, occurrence_id, schedule_assignee)
  values (v_task, p_occurrence_id, p_assignee);

  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_task, 'created', 'pending', auth.uid(), p_detail);

  if p_fallback then
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_task, 'routing_warning', null,
            'This recurring task resolved to nobody (no active recipient) — assigned to the platform owner instead');
  end if;

  insert into public.system_alert (
    alert_type, alert_domain, severity, assigned_to_user_id,
    title, description, action_url, context_key,
    source_entity_type, source_entity_id, triggered_by_action, escalation_status,
    task_id, promotable)
  values (
    'task_assigned', 'task', 'info', p_assignee::text,
    'New task: ' || btrim(p_template.title) || ' (due ' || p_due::text || ')',
    'Done when: ' || v_ac,
    '/tasks?task=' || v_task::text, 'task_assigned_' || v_task::text,
    'task', v_task::text, 'recurring_task', 'none',
    v_task, false);

  return v_task;
end;
$$;

revoke all on function public.recurring_task_insert_copy(public.recurring_task_template, uuid, date, uuid, text, boolean)
  from public, anon, authenticated, service_role;

-- Resolve every open alert for one task (task_id link, or sweep alerts linked
-- by source_entity only).
create or replace function public.recurring_task_resolve_alerts(p_task uuid, p_by text)
returns void
language sql
volatile
security definer
set search_path = public, pg_temp
as $$
  update public.system_alert a
     set resolved_at = now(), resolved_by = p_by
   where a.resolved_at is null
     and (a.task_id = p_task or (a.source_entity_type = 'task' and a.source_entity_id = p_task::text));
$$;

revoke all on function public.recurring_task_resolve_alerts(uuid, text) from public, anon, authenticated, service_role;

-- Daily templates only (called by the generator for every daily template it
-- runs, before today's copies are created). Cancels every still-open copy of
-- the template from an earlier creation day whose due date has passed:
--   • held by a current recipient                    → miss for the holder;
--   • hand-moved (Tasks page) away from the person
--     the schedule gave it to, who is still a recipient → miss for THAT person;
--   • otherwise (the template's recipient changed)    → 'recipient changed',
--                                                       not counted.
-- One recurring_task_miss row per creation day (merged across runs).
create or replace function public.recurring_task_supersede(p_template_id uuid, p_today date)
returns table (action text, person text, task_id uuid)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev  text := current_setting('app.recurring_task_rpc', true);
  v_miss_note constant text := 'Not completed — replaced by today''s task';
  v_gone_note constant text := 'Not completed — recipient changed';
  v_rcpt  uuid[];
  v_owner uuid := public.recurring_task_platform_owner();
  v_occ   uuid := null;
  v_date  date;
  v_ids   uuid[] := '{}';
  v_names text[] := '{}';
  v_who   uuid;
  v_name  text;
  r       record;
begin
  perform set_config('app.recurring_task_rpc', 'on', true);
  select coalesce(array_agg(rr.user_id), '{}') into v_rcpt
    from public.recurring_task_recipients(p_template_id) rr;
  if cardinality(v_rcpt) = 0 and v_owner is not null then
    v_rcpt := array[v_owner];   -- the fallback assignee is the current recipient
  end if;

  for r in
    select x.id, x.status, x.assigned_to,
           coalesce(c.schedule_assignee, x.assigned_to) as sched,
           o.id as occ_id, o.occurrence_date
      from public.task x
      join public.recurring_task_occurrence o on o.id = x.source_entity_id
      left join public.recurring_task_copy c on c.task_id = x.id
     where x.task_type = 'recurring_task'
       and o.template_id = p_template_id
       and o.occurrence_date < p_today
       and x.due_date < p_today
       and x.status in ('pending', 'rework')
     order by o.occurrence_date, o.id, x.id
     for update of x
  loop
    if v_occ is distinct from r.occ_id then
      if v_occ is not null and cardinality(v_ids) > 0 then
        perform public.recurring_task_record_miss(p_template_id, v_occ, v_date, v_ids, v_names, v_miss_note);
      end if;
      v_occ := r.occ_id; v_date := r.occurrence_date; v_ids := '{}'; v_names := '{}';
    end if;

    v_who := case when r.assigned_to = any (v_rcpt) then r.assigned_to
                  when r.sched = any (v_rcpt)       then r.sched
                  else null end;

    update public.task x
       set status = 'cancelled', closed_at = coalesce(x.closed_at, now()),
           last_activity_at = now(),
           review_note = case when v_who is null then v_gone_note else v_miss_note end
     where x.id = r.id and x.status in ('pending', 'rework');
    if not found then
      continue;
    end if;
    perform public.recurring_task_resolve_alerts(r.id, 'recurring_task_superseded');

    if v_who is not null then
      v_name := public.recurring_task_person_name(v_who);
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (r.id, 'superseded', r.status, 'cancelled', null,
              v_miss_note || case when v_who <> r.assigned_to
                                  then ' (counted for ' || coalesce(v_name, 'the original assignee') || ', moved by hand)'
                                  else '' end);
      if not (v_who = any (v_ids)) then
        v_ids := v_ids || v_who;
        v_names := v_names || coalesce(v_name, '?');
      end if;
      return query select 'superseded (missed)'::text, v_name, r.id;
    else
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (r.id, 'cancelled', r.status, 'cancelled', null, v_gone_note);
      return query select 'cancelled (recipient changed)'::text,
                          public.recurring_task_person_name(r.assigned_to), r.id;
    end if;
  end loop;

  if v_occ is not null and cardinality(v_ids) > 0 then
    perform public.recurring_task_record_miss(p_template_id, v_occ, v_date, v_ids, v_names, v_miss_note);
  end if;
  perform set_config('app.recurring_task_rpc', coalesce(v_prev, ''), true);
end;
$$;

revoke all on function public.recurring_task_supersede(uuid, date) from public, anon, authenticated, service_role;

-- Daily templates that are paused or past their end date: their still-open
-- copies whose due date has passed are cancelled ('Template paused' /
-- 'Template ended'), task_event 'cancelled', NOT counted as misses.
create or replace function public.recurring_task_close_stopped(p_today date)
returns table (action text, template_title text, person text, task_id uuid)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev  text := current_setting('app.recurring_task_rpc', true);
  v_note text;
  r      record;
begin
  perform set_config('app.recurring_task_rpc', 'on', true);
  for r in
    select x.id, x.status, x.assigned_to, t.title, t.is_paused
      from public.task x
      join public.recurring_task_occurrence o on o.id = x.source_entity_id
      join public.recurring_task_template t on t.id = o.template_id
     where x.task_type = 'recurring_task'
       and t.cadence = 'work_day'
       and (t.is_paused or (t.end_date is not null and t.end_date < p_today))
       and x.due_date < p_today
       and x.status in ('pending', 'rework')
     order by t.title, x.id
     for update of x
  loop
    v_note := case when r.is_paused then 'Template paused' else 'Template ended' end;
    update public.task x
       set status = 'cancelled', closed_at = coalesce(x.closed_at, now()),
           last_activity_at = now(), review_note = v_note
     where x.id = r.id and x.status in ('pending', 'rework');
    if not found then
      continue;
    end if;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (r.id, 'cancelled', r.status, 'cancelled', null, v_note);
    perform public.recurring_task_resolve_alerts(r.id, 'recurring_task_template_stopped');
    return query select ('cancelled (' || lower(v_note) || ')')::text, r.title,
                        public.recurring_task_person_name(r.assigned_to), r.id;
  end loop;
  perform set_config('app.recurring_task_rpc', coalesce(v_prev, ''), true);
end;
$$;

revoke all on function public.recurring_task_close_stopped(date) from public, anon, authenticated, service_role;

-- ── 9. The generator ────────────────────────────────────────────────────────
-- Creates today's tasks (Pacific). Dry run by default. p_include_paused only
-- with a dry run (to preview paused templates). Cron calls it as postgres;
-- signed-in users cannot execute it.
create or replace function public.generate_recurring_tasks(
  p_dry_run        boolean default true,
  p_date           date    default null,
  p_include_paused boolean default false)
returns table (
  action           text,
  template_title   text,
  recipient_name   text,
  recipient_email  text,
  recipient_reason text,
  occurrence_date  date,
  due_date         date,
  task_id          uuid)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_today constant date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_owner uuid := public.recurring_task_platform_owner();
  v_due   date;
  v_occ   uuid;
  v_other date;
  v_task  uuid;
  t       public.recurring_task_template;
  r       record;
  s       record;
begin
  if p_include_paused and not p_dry_run then
    raise exception 'p_include_paused is only allowed with a dry run' using errcode = '22023';
  end if;

  if not p_dry_run then
    -- A second run (or a Reassign) started at the same moment waits here; the
    -- second run then finds every copy already created and skips it.
    perform pg_advisory_xact_lock(hashtext('generate_recurring_tasks'));
  end if;

  if not public.is_work_day(v_today) then
    return query select 'not a work day'::text, null::text, null::text, null::text, null::text,
                        v_today, null::date, null::uuid;
    return;
  end if;

  -- Paused / ended daily templates: clear their overdue copies (not misses).
  if not p_dry_run then
    for s in select * from public.recurring_task_close_stopped(v_today) loop
      return query select s.action, s.template_title, s.person, null::text, null::text, v_today, null::date, s.task_id;
    end loop;
  end if;

  for t in
    select * from public.recurring_task_template tt
     where (not tt.is_paused or p_include_paused)
       and tt.start_date <= v_today
       and (tt.end_date is null or tt.end_date >= v_today)
       and public.recurring_task_occurs_on(tt.cadence, tt.weekday, tt.month_day, v_today, tt.non_work_day_rule)
     order by tt.created_at, tt.id
  loop
    v_due := public.recurring_task_due_date(t.due_rule, t.due_work_days, v_today);
    v_occ := md5('recurring_task:' || t.id::text || ':' || v_today::text)::uuid;

    -- Daily copies whose due date has passed are replaced first (see header).
    if not p_dry_run and t.cadence = 'work_day' then
      for s in select * from public.recurring_task_supersede(t.id, v_today) loop
        return query select s.action, t.title, s.person, null::text, null::text, v_today, v_due, s.task_id;
      end loop;
    end if;

    -- Another day's task already due that day? Skip, and record it where
    -- people can see it: a daily template whose due-by was shortened →
    -- 'skipped_day'; a weekly / monthly task a holiday pushed into this slot →
    -- 'merged_holiday'. Neither is a miss.
    select o.occurrence_date into v_other
      from public.recurring_task_occurrence o
     where o.template_id = t.id and o.due_date = v_due and o.occurrence_date <> v_today;
    if found then
      if not p_dry_run then
        insert into public.recurring_task_miss (template_id, task_date, kind, detail)
        values (t.id, v_today,
                case when t.cadence = 'work_day' then 'skipped_day' else 'merged_holiday' end,
                case when t.cadence = 'work_day'
                     then 'No task created: the task created ' || v_other::text || ' is already due ' || v_due::text
                     else 'Merged with the holiday-moved task created ' || v_other::text || ' (due ' || v_due::text || ')' end)
        on conflict (template_id, task_date, kind) do nothing;
      end if;
      return query select (case when t.cadence = 'work_day'
                                then 'skipped: this template already has a task due ' || v_due::text
                                     || ' (created ' || v_other::text || ')'
                                else 'merged with the holiday-moved task created ' || v_other::text
                                     || ' (due ' || v_due::text || ')' end)::text,
                          t.title, null::text, null::text, null::text, v_today, v_due, null::uuid;
      continue;
    end if;

    if not p_dry_run then
      insert into public.recurring_task_occurrence (id, template_id, occurrence_date, due_date)
      values (v_occ, t.id, v_today, v_due)
      on conflict do nothing;
    end if;

    -- Recipients; nobody → the platform owner (fallback).
    for r in
      select rr.user_id, rr.full_name, rr.email, rr.reason, false as fallback
        from public.recurring_task_recipients(t.id) rr
      union all
      select v_owner, public.recurring_task_person_name(v_owner), null::text, 'fallback (no active recipient)', true
       where v_owner is not null
         and not exists (select 1 from public.recurring_task_recipients(t.id))
      order by 2
    loop
      if exists (select 1 from public.task x
                  where x.task_type = 'recurring_task'
                    and x.source_entity_id = v_occ
                    and x.assigned_to = r.user_id) then
        return query select 'skipped: already created'::text, t.title, r.full_name, r.email, r.reason,
                            v_today, v_due, null::uuid;
        continue;
      end if;
      if p_dry_run then
        return query select 'would create'::text, t.title, r.full_name, r.email, r.reason,
                            v_today, v_due, null::uuid;
        continue;
      end if;
      v_task := public.recurring_task_insert_copy(
        t, v_occ, v_due, r.user_id,
        'Created by recurring task "' || t.title || '" for ' || v_today::text || ' (' || r.reason || ')',
        r.fallback);
      return query select case when v_task is null then 'skipped: already created' else 'created' end,
                          t.title, r.full_name, r.email, r.reason, v_today, v_due, v_task;
    end loop;

    if not exists (select 1 from public.recurring_task_recipients(t.id)) and v_owner is null then
      return query select 'skipped: no recipient and no platform owner'::text, t.title, null::text, null::text,
                          null::text, v_today, v_due, null::uuid;
    end if;

    if not p_dry_run then
      update public.recurring_task_template tt
         set last_created_date = v_today
       where tt.id = t.id;
    end if;
  end loop;
end;
$$;

revoke all on function public.generate_recurring_tasks(boolean, date, boolean) from public, anon, authenticated, service_role;

-- Preview: the dry run for the next p_work_days work days from p_from.
-- Signed-in callers must be managers; the SQL editor (no auth.uid()) may call it.
create or replace function public.preview_recurring_tasks(
  p_from           date    default null,
  p_work_days      int     default 10,
  p_include_paused boolean default false)
returns table (
  action           text,
  template_title   text,
  recipient_name   text,
  recipient_email  text,
  recipient_reason text,
  occurrence_date  date,
  due_date         date)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  d date := public.next_work_day_on_or_after(
              coalesce(p_from, (now() at time zone 'America/Los_Angeles')::date));
  k int  := 0;
begin
  if auth.uid() is not null and not public.can_manage_recurring_tasks() then
    raise exception 'Only an executive director or app manager can preview recurring tasks'
      using errcode = '42501';
  end if;
  while k < least(greatest(coalesce(p_work_days, 10), 1), 60) loop
    return query
      select g.action, g.template_title, g.recipient_name, g.recipient_email, g.recipient_reason,
             g.occurrence_date, g.due_date
        from public.generate_recurring_tasks(true, d, p_include_paused) g;
    k := k + 1;
    d := public.next_work_day_on_or_after(d + 1);
  end loop;
end;
$$;

revoke all on function public.preview_recurring_tasks(date, int, boolean) from public, anon;
grant execute on function public.preview_recurring_tasks(date, int, boolean) to authenticated;

-- Who would receive this template today, and why (for the screen).
create or replace function public.recurring_task_template_recipients(p_template_id uuid)
returns table (user_id uuid, email text, full_name text, reason text)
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
  return query select * from public.recurring_task_recipients(p_template_id) order by 3;
end;
$$;

revoke all on function public.recurring_task_template_recipients(uuid) from public, anon;
grant execute on function public.recurring_task_template_recipients(uuid) to authenticated;

-- Roles anyone holds today (main or additional), for the role picker.
create or replace function public.recurring_task_role_options()
returns table (role text)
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
    select distinct x.r
      from (
        select public.normalize_role(fa.assigned_role) as r from public.functional_assignment fa
        union all
        select public.normalize_role(ar)
          from public.functional_assignment fa,
               jsonb_array_elements_text(coalesce(fa.additional_roles, '[]'::jsonb)) ar
      ) x
     where x.r is not null and btrim(x.r) <> ''
     order by 1;
end;
$$;

revoke all on function public.recurring_task_role_options() from public, anon;
grant execute on function public.recurring_task_role_options() to authenticated;

-- ── 10. Reassign the open task(s) ───────────────────────────────────────────
-- Brings every occurrence of the template that still has an open copy
-- (pending / rework, created on or before today) in line with the template's
-- CURRENT recipients (nobody → the platform owner). For a daily template only
-- today's occurrence is touched: earlier daily copies are replaced by the
-- generator, and moving one would hand the new person a copy about to be
-- cancelled. Per occurrence:
--   • an open copy held by someone no longer a recipient MOVES to a recipient
--     who has no copy: assignee, reviewer (if it was the old assignee), the
--     acknowledge / reminder / escalation / snooze / question fields reset, its
--     one alert row re-pointed and reopened (system_alert allows one row per
--     task), sweep alerts resolved, a pending reassignment request closed;
--   • one left over is CANCELLED (pending request declined);
--   • a recipient still without a copy gets one.
-- Submitted / approved / cancelled copies are left alone. Takes the
-- generator's lock, so it never races a run.
-- p_as_of exists for the proof script; the screen passes nothing (= today).
create or replace function public.recurring_task_reassign_open(
  p_template_id uuid,
  p_as_of       date default null)
returns table (action text, recipient_name text, task_id uuid)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_prev   text := current_setting('app.recurring_task_rpc', true);
  v_today  constant date := coalesce(p_as_of, (now() at time zone 'America/Los_Angeles')::date);
  v_actor  uuid := auth.uid();
  v_owner  uuid := public.recurring_task_platform_owner();
  v_tpl    public.recurring_task_template;
  v_occ    public.recurring_task_occurrence;
  v_rcpt   uuid[];
  v_fall   boolean;
  v_new    uuid[];
  v_any    boolean := false;
  v_stale  record;
  v_target uuid;
  v_name   text;
  v_task   uuid;
  v_note   text;
begin
  if not public.can_manage_recurring_tasks() then
    raise exception 'Only an executive director or app manager can reassign recurring tasks'
      using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('generate_recurring_tasks'));

  select * into v_tpl from public.recurring_task_template where id = p_template_id;
  if not found then
    raise exception 'Recurring task template not found' using errcode = 'P0002';
  end if;

  select coalesce(array_agg(rr.user_id order by rr.full_name), '{}') into v_rcpt
    from public.recurring_task_recipients(p_template_id) rr;
  v_fall := cardinality(v_rcpt) = 0;
  if v_fall then
    if v_owner is null then
      return query select 'refused: the template resolves to nobody and there is no platform owner'::text,
                          null::text, null::uuid;
      return;
    end if;
    v_rcpt := array[v_owner];
  end if;

  perform set_config('app.recurring_task_rpc', 'on', true);
  for v_occ in
    select o.*
      from public.recurring_task_occurrence o
     where o.template_id = p_template_id
       and o.occurrence_date <= v_today
       and (v_tpl.cadence <> 'work_day' or o.occurrence_date = v_today)
       and exists (select 1 from public.task x
                    where x.task_type = 'recurring_task' and x.source_entity_id = o.id
                      and x.status in ('pending', 'rework'))
     order by o.occurrence_date
  loop
    v_any := true;

    select coalesce(array_agg(u order by public.recurring_task_person_name(u)), '{}') into v_new
      from unnest(v_rcpt) u
     where not exists (select 1 from public.task x
                        where x.task_type = 'recurring_task' and x.source_entity_id = v_occ.id
                          and x.assigned_to = u);

    for v_stale in
      select x.id, x.assigned_to, x.status, x.reviewer_id
        from public.task x
       where x.task_type = 'recurring_task' and x.source_entity_id = v_occ.id
         and x.status in ('pending', 'rework')
         and not (x.assigned_to = any (v_rcpt))
       order by x.created_at
       for update
    loop
      if cardinality(v_new) > 0 then
        v_target := v_new[1];
        v_new := v_new[2:];
        v_name := public.recurring_task_person_name(v_target);

        update public.task x
           set assigned_to            = v_target,
               reviewer_id            = case when x.reviewer_id = v_stale.assigned_to then v_target else x.reviewer_id end,
               acknowledged_at        = null,
               acknowledged_by        = null,
               reminder_stage         = null,
               last_reminder_at       = null,
               escalated_at           = null,
               escalated_to           = null,
               snoozed_until          = null,
               question_pending_since = null,
               last_activity_at       = now()
         where x.id = v_stale.id;
        update public.recurring_task_copy c set schedule_assignee = v_target where c.task_id = v_stale.id;

        insert into public.task_event (task_id, event, actor_id, detail)
        values (v_stale.id, 'reassigned', v_actor,
                'Recurring task recipient changed — moved from '
                || coalesce(public.recurring_task_person_name(v_stale.assigned_to), 'the previous assignee')
                || ' to ' || coalesce(v_name, 'the new recipient'));
        if v_fall then
          insert into public.task_event (task_id, event, actor_id, detail)
          values (v_stale.id, 'routing_warning', null,
                  'This recurring task resolved to nobody (no active recipient) — assigned to the platform owner instead');
        end if;

        -- Sweep reminder / escalation alerts (no task_id) belonged to the old assignee.
        update public.system_alert a
           set resolved_at = now(), resolved_by = 'recurring_task_reassigned'
         where a.resolved_at is null and a.task_id is null
           and a.source_entity_type = 'task' and a.source_entity_id = v_stale.id::text;

        -- The one task-linked alert row: re-point and reopen it.
        update public.system_alert a
           set assigned_to_user_id = v_target::text,
               title        = 'New task: ' || x.title || ' (due ' || x.due_date::text || ')',
               description  = 'Done when: ' || x.acceptance_criteria,
               resolved_at  = null,
               resolved_by  = null,
               notified_at  = null,
               triggered_at = now()
          from public.task x
         where a.task_id = v_stale.id and x.id = v_stale.id;
        if not found then
          insert into public.system_alert (
            alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url, context_key,
            source_entity_type, source_entity_id, triggered_by_action, escalation_status, task_id, promotable)
          select 'task_assigned', 'task', 'info', v_target::text,
                 'New task: ' || x.title || ' (due ' || x.due_date::text || ')', 'Done when: ' || x.acceptance_criteria,
                 '/tasks?task=' || x.id::text, 'task_assigned_' || x.id::text,
                 'task', x.id::text, 'recurring_task', 'none', x.id, false
            from public.task x where x.id = v_stale.id;
        end if;

        update public.task_reassignment_request q
           set status = 'reassigned', resolved_at = now(), resolved_by = v_actor,
               new_assignee_id = v_target, resolution_note = 'Moved by the recurring task schedule',
               updated_at = now()
         where q.task_id = v_stale.id and q.status = 'pending';

        return query select 'moved'::text, v_name, v_stale.id;
      else
        v_note := 'Cancelled - no longer a recipient of this recurring task';
        update public.task x
           set status = 'cancelled', closed_at = coalesce(x.closed_at, now()),
               last_activity_at = now(), review_note = v_note
         where x.id = v_stale.id;
        insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
        values (v_stale.id, 'cancelled', v_stale.status, 'cancelled', v_actor, v_note);
        perform public.recurring_task_resolve_alerts(v_stale.id, 'recurring_task_reassigned');
        update public.task_reassignment_request q
           set status = 'declined', resolved_at = now(), resolved_by = v_actor,
               resolution_note = v_note, updated_at = now()
         where q.task_id = v_stale.id and q.status = 'pending';
        return query select 'cancelled'::text, public.recurring_task_person_name(v_stale.assigned_to), v_stale.id;
      end if;
    end loop;

    foreach v_target in array v_new loop
      v_task := public.recurring_task_insert_copy(
        v_tpl, v_occ.id, v_occ.due_date, v_target,
        'Added by "reassign" on recurring task "' || v_tpl.title || '"', v_fall);
      return query select case when v_task is null then 'skipped: already has a copy' else 'added' end,
                          public.recurring_task_person_name(v_target), v_task;
    end loop;
  end loop;

  perform set_config('app.recurring_task_rpc', coalesce(v_prev, ''), true);
  if not v_any then
    return query select case when v_tpl.cadence = 'work_day'
                             then 'nothing to reassign: no open task created today for this template'
                             else 'nothing to reassign: this template has no open task' end::text,
                        null::text, null::uuid;
  end if;
end;
$$;

revoke all on function public.recurring_task_reassign_open(uuid, date) from public, anon;
grant execute on function public.recurring_task_reassign_open(uuid, date) to authenticated;

-- ── 11. First to finish clears it for everyone (shared mode) ────────────────
-- Same pattern as task_close_birthday_report_siblings. Each UPDATE re-checks
-- the status, so a nested firing cannot close or log a copy twice.
create or replace function public.task_close_recurring_task_siblings()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_prev   text := current_setting('app.recurring_task_rpc', true);
  v_closer uuid := coalesce(auth.uid(), new.assigned_to);
  v_name   text;
  v_note   text;
  v_now    timestamptz := now();
  v_sib    record;
begin
  if new.task_type is distinct from 'recurring_task' or new.source_entity_id is null then
    return null;
  end if;

  if exists (select 1
               from public.recurring_task_occurrence o
               join public.recurring_task_template t on t.id = o.template_id
              where o.id = new.source_entity_id and t.mode = 'shared') then
    select nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), '')
      into v_name from public.user_profile up where up.id = v_closer;
    if v_name is null then
      select nullif(btrim(btrim(coalesce(up.first_name, '')) || ' ' || btrim(coalesce(up.last_name, ''))), '')
        into v_name from public.user_profile up where up.id = new.assigned_to;
    end if;
    v_note := 'Closed automatically - done by ' || coalesce(v_name, 'another assignee') || ' on '
              || to_char(coalesce(new.completed_datetime, new.closed_at, v_now) at time zone 'America/Los_Angeles',
                         'Mon FMDD, FMHH12:MI AM') || ' PT';

    perform set_config('app.recurring_task_rpc', 'on', true);
    for v_sib in
      select t.id, t.status
        from public.task t
       where t.task_type = 'recurring_task'
         and t.source_entity_id = new.source_entity_id
         and t.id <> new.id
         and t.status in ('pending', 'rework', 'submitted')
       for update
    loop
      update public.task t
         set status           = 'approved',
             reviewed_at      = coalesce(t.reviewed_at, v_now),
             closed_at        = coalesce(t.closed_at, v_now),
             last_activity_at = v_now,
             review_note      = v_note
       where t.id = v_sib.id
         and t.task_type = 'recurring_task'
         and t.source_entity_id = new.source_entity_id
         and t.status in ('pending', 'rework', 'submitted');
      if not found then
        continue;
      end if;

      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_sib.id, 'approved', v_sib.status, 'approved', v_closer, v_note);

      update public.system_alert a
         set resolved_at = v_now, resolved_by = 'recurring_task_sibling_close'
       where a.resolved_at is null
         and (a.task_id = v_sib.id or (a.source_entity_type = 'task' and a.source_entity_id = v_sib.id::text));
    end loop;
    perform set_config('app.recurring_task_rpc', coalesce(v_prev, ''), true);
  end if;

  -- The completer's own alerts are finished (both modes).
  update public.system_alert a
     set resolved_at = v_now, resolved_by = 'recurring_task_done'
   where a.resolved_at is null
     and (a.task_id = new.id or (a.source_entity_type = 'task' and a.source_entity_id = new.id::text));

  return null;
end;
$$;

create or replace trigger trg_task_close_recurring_task_siblings
  after update of status on public.task
  for each row
  when (new.task_type = 'recurring_task'
        and new.status = 'approved'
        and old.status is distinct from 'approved')
  execute function public.task_close_recurring_task_siblings();

-- ── 11b. resolve_alert_tasks(): skip recurring copies ───────────────────────
-- Live text (pg_get_functiondef, 2026-11-04) with ONE added condition:
--   and t.task_type is distinct from 'recurring_task'
-- Why: it cancels any open task whose task_id-linked alert is resolved. The
-- generator's task_assigned alert carries task_id (the morning digest needs
-- it), and the Tasks page resolves that alert when a copy is reassigned,
-- submitted for review or (refused) deleted, so the next 15:45 UTC
-- promote_alerts_to_tasks run would silently cancel the copy — no event, no
-- miss. Every other task type is handled exactly as before. Owner, grants
-- (CREATE OR REPLACE keeps them) and signature are unchanged.
create or replace function public.resolve_alert_tasks()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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
     and t.status not in ('approved', 'cancelled')
     and t.task_type is distinct from 'recurring_task';

  get diagnostics v_closed = row_count;
  return v_closed;
end;
$function$;

-- ── 12. Who missed what ─────────────────────────────────────────────────────
-- Reads the locked recurring_task_miss table. security_invoker: the table's
-- row security applies, so only an executive director / app manager sees rows.
create or replace view public.recurring_task_missed
with (security_invoker = true) as
select m.task_date,
       m.kind,
       t.title           as template_title,
       m.assignee_names,
       m.assignee_ids,
       m.detail,
       m.recorded_at,
       m.template_id,
       m.occurrence_id
  from public.recurring_task_miss m
  join public.recurring_task_template t on t.id = m.template_id;

revoke all on public.recurring_task_missed from public, anon, authenticated;
grant select on public.recurring_task_missed to authenticated;

-- ── 13. Seed templates (all PAUSED) ─────────────────────────────────────────
-- Esther = the login tikotikocaesther@gmail.com. A missing login inserts
-- nothing for that template (insert … select); it never fails the migration.
-- Priority: normal for 1, 2, 6, 7, 8; low for 3, 4, 5 (owner decision).
insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_user_id, mode, cadence, weekday, due_work_days,
   task_department, priority, is_paused, created_by)
select v.title, v.instructions, 'person', e.id, 'shared', v.cadence, v.weekday, v.due,
       v.dept, v.prio, true, public.recurring_task_platform_owner()
  from (values
    (1, 'Run and send time reports to the homes',
        'Run the time reports and send them to each home.',
        'work_day', null::int, 0, null::text, 'normal'),
    (2, 'Update holds and returns from home messages',
        'Check all Teams messages from the homes for residents leaving or returning, then mark those residents On Hold or Returned.',
        'work_day', null, 0, null, 'normal'),
    (3, 'Daily office cleaning',
        'Clean all doors, clean the kitchen, straighten the conference room, prepare the lobby, and restock pads in the ladies'' restroom.',
        'work_day', null, 0, 'office', 'low'),
    (4, 'Order office and kitchen replenishments',
        'Order office and kitchen replenishments.',
        'weekly', 2, 0, null, 'low'),
    (5, 'Monthly deep clean',
        'Deep clean the kitchen; sweep and mop the kitchen and executive-office floors; clean all windows; spot-check and clean walls and furniture; wipe all surfaces; sanitize every touch point (light switches, doorknobs, handles, microwave, coffee pots, cabinet doors, countertops) with cleansing wipes.',
        'monthly_first_work_day', null, 5, null, 'low')
  ) as v(ord, title, instructions, cadence, weekday, due, dept, prio)
  join public.user_profile e on lower(e.email) = 'tikotikocaesther@gmail.com'
 where not exists (select 1 from public.recurring_task_template x where x.title = v.title)
 order by v.ord;

insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_role, include_backups, mode, cadence, weekday, due_work_days,
   due_rule, priority, is_paused, created_by)
select v.title, v.instructions, 'role', v.role, true, 'shared', v.cadence, v.weekday, v.due,
       v.rule, 'normal', true, public.recurring_task_platform_owner()
  from (values
    (6, 'Send SBAs to the homes and follow up on unsigned ones',
        'Send SBAs to the homes and follow up on any that are still unsigned.',
        'resident_services_coordinator', 'work_day', null::int, 0, 'work_days'),
    (7, 'Weekly insurance check',
        'Complete this week''s insurance verification on the Weekly Insurance Check page (/weekly-insurance-check).',
        'resident_services_coordinator', 'weekly', 1, 0, 'end_of_week'),
    (8, 'Check the payment box',
        'Collect the payments residents'' admins drop in the black box on the wall by the main door, and post them.',
        'accounting_manager', 'work_day', null, 0, 'work_days')
  ) as v(ord, title, instructions, role, cadence, weekday, due, rule)
 where not exists (select 1 from public.recurring_task_template x where x.title = v.title)
 order by v.ord;

-- Seeds 9–13 (9–12 added 2026-11-05, 13 added 2026-11-07, owner requests), also PAUSED. Esther =
-- tikotikocaesther@gmail.com, Nina = ninaj1984@gmail.com; a missing login
-- inserts nothing for that template. 10 and 11 use the business day BEFORE
-- when the date is not a work day; 9 and 12 use the default (next work day).
-- 12 is ONE combined task, not one per LLC. 13 (daily trash) took "take out
-- all trash" out of template 3 (daily office cleaning).
insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_user_id, mode, cadence, weekday, month_day,
   due_work_days, non_work_day_rule, task_department, priority, is_paused, created_by)
select v.title, v.instructions, 'person', u.id, 'shared', v.cadence, v.weekday, v.month_day,
       v.due, v.rule, v.dept, 'normal', true, public.recurring_task_platform_owner()
  from (values
    (9,  'tikotikocaesther@gmail.com', 'Shred everything in the shred basket',
         'Shred everything in the shred basket.',
         'weekly', 5, null::int, 0, 'next', null::text),
    (10, 'ninaj1984@gmail.com', 'Check the placement bank account',
         'Check the placement bank account.',
         'monthly_day', null, 14, 0, 'previous', null),
    (11, 'ninaj1984@gmail.com', 'Pay out placement agents',
         'Pay out the placement agents. They are paid by hand until the lead pipeline is fixed and this is automated.',
         'monthly_day', null, 1, 2, 'previous', null),
    (12, 'ninaj1984@gmail.com', 'Process all placement fees from the LLCs to Sac Senior Placement for any move-ins last week',
         'Process all placement fees from the LLCs to Sac Senior Placement for any move-ins last week, as one combined task for all LLCs. Paid by hand until the lead pipeline is fixed and this is automated.',
         'weekly', 2, null, 0, 'next', null),
    (13, 'tikotikocaesther@gmail.com', 'Empty all trash cans and take the trash to the dumpster',
         'Empty all trash cans from all offices, then take all the trash out to the big dumpster.',
         'work_day', null, null, 0, 'next', 'office')
  ) as v(ord, email, title, instructions, cadence, weekday, month_day, due, rule, dept)
  join public.user_profile u on lower(u.email) = v.email
 where not exists (select 1 from public.recurring_task_template x where x.title = v.title)
 order by v.ord;

-- ── 14. The daily job, registered INACTIVE ──────────────────────────────────
-- 14:07 UTC Mon–Fri = 07:07 PDT / 06:07 PST, always the same Pacific weekday;
-- before the 15:00 UTC task-reminder-sweep and the 15:50 UTC digest. The
-- function itself skips holidays (Pacific date).
do $$
declare
  v_jobid bigint;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed here — recurring-tasks-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'recurring-tasks-daily') then
    perform cron.unschedule('recurring-tasks-daily');
  end if;
  v_jobid := cron.schedule('recurring-tasks-daily', '7 14 * * 1-5',
                           'select public.generate_recurring_tasks(false);');
  perform cron.alter_job(v_jobid, active := false);
end $$;
