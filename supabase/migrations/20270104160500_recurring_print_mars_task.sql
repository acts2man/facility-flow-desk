-- "Print MARs" monthly task (group decision, December 2026 meeting).
-- The task appears on the MONDAY OF THE LAST BUSINESS WEEK of each month and is due
-- that Friday, so the next month's MARs are in the homes by the 1st.
--
-- What changes:
--   1. A new cadence, 'monthly_last_week_monday', allowed by the template CHECKs
--      (no weekday / month day / anchor date, like the other monthly cadence).
--   2. recurring_task_creates_on() (the one function the generator asks "does this
--      template create a copy today?") answers that cadence itself. The body is the
--      live body, read 2026-12-31, plus one branch. The generator, cron job
--      recurring-tasks-daily and the task guard are NOT touched.
--   3. One template, PAUSED: "Print next month's MARs". Recipient role office_manager
--      (backups included, shared, no reviewer) is a starting choice, not a decision:
--      an executive changes the recipient on the Recurring Tasks screen and unpauses it.
--
-- Rule: L = last work day of the month (Mon-Fri, holidays excluded). The scheduled
-- date is the Monday of L's week; if that Monday is a holiday it moves by the
-- template's non-work-day rule (default: next work day). Created that day, due 4 work
-- days later (the Friday).
set local lock_timeout = '3s';

alter table public.recurring_task_template
  drop constraint if exists recurring_task_template_cadence_check,
  add constraint recurring_task_template_cadence_check
    check (cadence in ('work_day', 'weekly', 'every_other_week', 'monthly_first_work_day',
                       'monthly_day', 'monthly_last_week_monday'));

create or replace function public.recurring_task_last_week_monday_on(p_date date, p_rule text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  m date;
  l date;
  mon date;
begin
  if not public.is_work_day(p_date) then
    return false;
  end if;
  -- the month holding p_date, and the one before (a shift stays inside one week)
  foreach m in array array[date_trunc('month', p_date - 7)::date, date_trunc('month', p_date)::date] loop
    l := public.prev_work_day_on_or_before((m + interval '1 month' - interval '1 day')::date);
    mon := l - (extract(isodow from l)::int - 1);
    if public.recurring_task_shift(mon, p_rule) = p_date then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

revoke all on function public.recurring_task_last_week_monday_on(date, text) from public, anon, authenticated, service_role;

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
  if p_template.cadence = 'monthly_last_week_monday' then
    return public.recurring_task_last_week_monday_on(s, p_template.non_work_day_rule);
  end if;
  return public.recurring_task_occurs_on(p_template.cadence, p_template.weekday, p_template.month_day,
                                         s, p_template.non_work_day_rule);
end;
$$;

revoke all on function public.recurring_task_creates_on(public.recurring_task_template, date) from public, anon, authenticated, service_role;

insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_role, include_backups, mode, cadence,
   non_work_day_rule, create_work_days_before, due_work_days, due_rule, priority, is_paused,
   created_by)
select 'Print next month''s MARs',
       E'Print the MAR sheets for every resident for next month (Medications > Print > MAR sheets) and get them to the home. They must be in the home by the 1st.\n\nEach MAR is four to five seven-day sheets. After this, a medication change only needs the remaining sheets reprinted.',
       'role', 'office_manager', true, 'shared', 'monthly_last_week_monday',
       'next', 0, 4, 'work_days', 'normal', true, public.recurring_task_platform_owner()
 where not exists (select 1 from public.recurring_task_template x where x.title = 'Print next month''s MARs');
