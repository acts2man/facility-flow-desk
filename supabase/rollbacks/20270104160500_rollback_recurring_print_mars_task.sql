-- Rolls back 20270104160500: removes the template and the new cadence.
delete from public.recurring_task_template where title = 'Print next month''s MARs' and cadence = 'monthly_last_week_monday' and is_paused;
create or replace function public.recurring_task_creates_on(
  p_template public.recurring_task_template, p_date date)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare s date;
begin
  if not public.is_work_day(p_date) then return false; end if;
  s := public.add_work_days(p_date, coalesce(p_template.create_work_days_before, 0));
  if p_template.cadence = 'every_other_week' then
    return public.recurring_task_every_other_week_on(p_template.anchor_date, s, p_template.non_work_day_rule);
  end if;
  return public.recurring_task_occurs_on(p_template.cadence, p_template.weekday, p_template.month_day, s, p_template.non_work_day_rule);
end;
$$;
drop function if exists public.recurring_task_last_week_monday_on(date, text);
alter table public.recurring_task_template
  drop constraint if exists recurring_task_template_cadence_check,
  add constraint recurring_task_template_cadence_check
    check (cadence in ('work_day', 'weekly', 'every_other_week', 'monthly_first_work_day', 'monthly_day'));
