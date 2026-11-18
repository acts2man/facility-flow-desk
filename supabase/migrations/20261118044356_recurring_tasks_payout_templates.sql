-- Recurring tasks: every-other-week cadence, "create N work days before", and
-- three payout templates (owner decisions 2026-11-18).
--
-- Builds on 20261117180100_recurring_tasks.sql (live). Full description:
-- docs/RECURRING_TASKS.md. Proof: supabase/tests/recurring_tasks/03_payout_templates_rollback_test.sql
-- (BEGIN … ROLLBACK), plus a re-run of 01_dry_run_rollback_test.sql with this
-- file added, so the 13 existing templates are shown to be unchanged.
--
-- What changes
--   1. recurring_task_template gains two columns:
--        anchor_date              the first scheduled date of an every_other_week
--                                 template (e.g. the first payout Friday). NULL for
--                                 every other cadence.
--        create_work_days_before  0–10, default 0: the copy is created this many
--                                 work days BEFORE the scheduled date. 0 = created
--                                 on the scheduled date itself, which is exactly
--                                 how every existing template already works.
--      due_work_days is still counted from the day the copy is created.
--   2. New cadence every_other_week: weekday (1 = Mon … 5 = Fri) plus
--      anchor_date, which must fall on that weekday. Scheduled dates are the
--      anchor and every 14 days after it (never before it). A date that is not
--      a work day moves by non_work_day_rule ('next' / 'previous'), as for
--      weekly. Example: anchor Fri 2026-12-04, 'previous' → Fri Jan 1 2027 (a
--      holiday) becomes Thu Dec 31 2026.
--   3. public.recurring_task_creates_on(template, date): "does this template
--      create a copy on this date?" = the date is a work day and the date
--      create_work_days_before work days later is a scheduled date.
--      generate_recurring_tasks() now asks this instead of calling
--      recurring_task_occurs_on() directly. That is the ONLY change to the
--      generator (its text is otherwise byte-identical to 20261117180100). For a
--      template with create_work_days_before = 0 and a cadence other than
--      every_other_week the answer is exactly recurring_task_occurs_on(), so the
--      13 existing templates behave as before.
--   4. Holiday 2027-07-05 (Independence Day observed; July 4 2027 is a Sunday),
--      so the Admin payout on the 5th of July 2027 moves to Fri Jul 2, matching
--      Team Hub.
--   5. Three templates, all PAUSED, to the executive_director role (backups on;
--      none today), shared mode, no reviewer, normal priority:
--        Caregiver payout prep          every_other_week, Fri, anchor 2026-12-04,
--                                       'previous', created 4 work days before,
--                                       due 2 work days after creation
--                                       (= 2 work days before payout).
--        Admin payout prep (5th)        monthly_day 5,  'previous', created 3 work
--        Admin payout prep (20th)       monthly_day 20, 'previous', days before,
--                                       due 2 work days after creation
--                                       (= the work day before payout).
-- Nothing is turned on: the templates are paused and the recurring-tasks-daily
-- job stays inactive. No existing cron job, policy or grant is changed.

-- ── 1. Columns and checks ──────────────────────────────────────────────────
alter table public.recurring_task_template
  add column if not exists anchor_date date,
  add column if not exists create_work_days_before int not null default 0;

-- Named explicitly. None of these names is one Postgres would generate for a
-- column check on this table (<table>_<column>_check), so they cannot clash.
alter table public.recurring_task_template
  drop constraint if exists recurring_task_template_create_before_range,
  add constraint recurring_task_template_create_before_range
    check (create_work_days_before between 0 and 10);

-- The cadence list: the column's own check (automatically named
-- recurring_task_template_cadence_check) is replaced by one that also allows
-- every_other_week.
alter table public.recurring_task_template
  drop constraint if exists recurring_task_template_cadence_check,
  add constraint recurring_task_template_cadence_check
    check (cadence in ('work_day', 'weekly', 'every_other_week', 'monthly_first_work_day', 'monthly_day'));

alter table public.recurring_task_template
  drop constraint if exists recurring_task_template_cadence_fields_check,
  add constraint recurring_task_template_cadence_fields_check check (
    case cadence
      when 'weekly'           then weekday between 1 and 5 and month_day is null and anchor_date is null
      when 'every_other_week' then weekday between 1 and 5 and month_day is null and anchor_date is not null
                                   and extract(isodow from anchor_date)::int = weekday
      when 'monthly_day'      then month_day between 1 and 31 and weekday is null and anchor_date is null
      else weekday is null and month_day is null and anchor_date is null
    end
  );

-- ── 2. every_other_week ─────────────────────────────────────────────────────
-- True when p_date is the (shifted) day of a scheduled date anchor + 14·k, k ≥ 0.
-- A shift moves a date by less than a week, so only the scheduled date on/after
-- p_date and the one 14 days before it can land on p_date.
create or replace function public.recurring_task_every_other_week_on(
  p_anchor date, p_date date, p_rule text default 'next')
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  t  date;
  t0 date;
begin
  if p_anchor is null or not public.is_work_day(p_date) then
    return false;
  end if;
  t0 := p_date + ((((p_anchor - p_date) % 14) + 14) % 14);
  foreach t in array array[t0 - 14, t0] loop
    if t >= p_anchor and public.recurring_task_shift(t, p_rule) = p_date then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

revoke all on function public.recurring_task_every_other_week_on(date, date, text) from public, anon, authenticated, service_role;

-- ── 3. Does this template create a copy on p_date? ──────────────────────────
create or replace function public.recurring_task_creates_on(
  p_template public.recurring_task_template, p_date date)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  s date;
begin
  if not public.is_work_day(p_date) then
    return false;
  end if;
  -- The scheduled date this copy is for (= p_date when nothing is set).
  s := public.add_work_days(p_date, coalesce(p_template.create_work_days_before, 0));
  if p_template.cadence = 'every_other_week' then
    return public.recurring_task_every_other_week_on(p_template.anchor_date, s, p_template.non_work_day_rule);
  end if;
  return public.recurring_task_occurs_on(p_template.cadence, p_template.weekday, p_template.month_day,
                                         s, p_template.non_work_day_rule);
end;
$$;

revoke all on function public.recurring_task_creates_on(public.recurring_task_template, date) from public, anon, authenticated, service_role;

-- ── 4. The generator: one line changed (recurring_task_creates_on) ─────────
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
       and public.recurring_task_creates_on(tt, v_today)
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

-- ── 5. Holiday: Independence Day observed, 2027 ────────────────────────────
insert into public.holidays (holiday_date, name) values
  ('2027-07-05', 'Independence Day (observed)')
on conflict (holiday_date) do nothing;

-- ── 6. Payout templates (paused) ────────────────────────────────────────────
insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_role, include_backups, mode, cadence, weekday,
   month_day, anchor_date, non_work_day_rule, create_work_days_before, due_work_days, due_rule,
   priority, is_paused, created_by)
select v.title, v.instructions, 'role', 'executive_director', true, 'shared', v.cadence, v.weekday,
       v.month_day, v.anchor, 'previous', v.before, 2, 'work_days',
       'normal', true, public.recurring_task_platform_owner()
  from (values
    (1, 'Caregiver payout prep',
        'Complete payout preview, set up all ACH transfers in banks, and send live check preparations to accountant by 7AM the day before payout.',
        'every_other_week', 5, null::int, date '2026-12-04', 4),
    (2, 'Admin payout prep (5th)',
        'Complete any manual adjustments for deductions or bonuses before payout day.',
        'monthly_day', null, 5, null::date, 3),
    (3, 'Admin payout prep (20th)',
        'Complete any manual adjustments for deductions or bonuses before payout day.',
        'monthly_day', null, 20, null::date, 3)
  ) as v(ord, title, instructions, cadence, weekday, month_day, anchor, before)
 where not exists (select 1 from public.recurring_task_template x where x.title = v.title)
 order by v.ord;
