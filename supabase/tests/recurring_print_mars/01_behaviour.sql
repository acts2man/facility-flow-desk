-- Behaviour of the last-week-Monday cadence against stub work-day helpers (Mon-Fri minus holidays).
create temp table _r(ok boolean, label text);
create or replace function pg_temp.chk(l text, ok boolean) returns void language sql as $$ insert into _r values (ok, l) $$;
-- expected dates (scheduled Monday), Dec 2026 .. 2027
select pg_temp.chk('Dec 2026 -> Mon Dec 28 only', (select array_agg(d::date order by d) from generate_series(date '2026-12-01', date '2026-12-31', '1 day') d where public.recurring_task_last_week_monday_on(d::date, 'next')) = array[date '2026-12-28']);
select pg_temp.chk('Jan 2027 -> Mon Jan 25 only', (select array_agg(d::date order by d) from generate_series(date '2027-01-01', date '2027-01-31', '1 day') d where public.recurring_task_last_week_monday_on(d::date, 'next')) = array[date '2027-01-25']);
-- Feb 2027: last work day Fri Feb 26 -> Mon Feb 22
select pg_temp.chk('Feb 2027 -> Mon Feb 22', (select array_agg(d::date order by d) from generate_series(date '2027-02-01', date '2027-02-28', '1 day') d where public.recurring_task_last_week_monday_on(d::date, 'next')) = array[date '2027-02-22']);
-- May 2027: May 31 is a Monday (holiday stub: Memorial Day) -> last work day Fri May 28 -> Mon May 24
select pg_temp.chk('May 2027 -> Mon May 24', (select array_agg(d::date order by d) from generate_series(date '2027-05-01', date '2027-05-31', '1 day') d where public.recurring_task_last_week_monday_on(d::date, 'next')) = array[date '2027-05-24']);
-- A month ending on a Monday that is a work day: Aug 2026 ends Mon Aug 31 -> Monday of that week IS Aug 31
select pg_temp.chk('Aug 2026 -> Mon Aug 31', (select array_agg(d::date order by d) from generate_series(date '2026-08-01', date '2026-09-05', '1 day') d where public.recurring_task_last_week_monday_on(d::date, 'next')) = array[date '2026-08-31']);
-- Holiday Monday shifts to Tuesday: stub holiday 2027-02-22 -> 'next' gives Tue Feb 23
insert into public.holidays(d) values (date '2027-02-22') on conflict do nothing;
select pg_temp.chk('holiday Monday shifts next -> Tue Feb 23', (select array_agg(d::date order by d) from generate_series(date '2027-02-15', date '2027-03-02', '1 day') d where public.recurring_task_last_week_monday_on(d::date, 'next')) = array[date '2027-02-23']);
select pg_temp.chk('weekend never', not public.recurring_task_last_week_monday_on(date '2026-12-27', 'next'));
-- every month of 2027 has exactly one date
select pg_temp.chk('exactly one per month in 2027', (select bool_and(c = 1) from (select date_trunc('month', d) m, count(*) c from generate_series(date '2027-03-01', date '2027-12-31', '1 day') d where public.recurring_task_last_week_monday_on(d::date, 'next') group by 1) q));
-- creates_on through the template row
insert into public.recurring_task_template (title, cadence, non_work_day_rule, create_work_days_before) values ('x', 'monthly_last_week_monday', 'next', 0);
select pg_temp.chk('creates_on true on Dec 28 2026', (select public.recurring_task_creates_on(t, date '2026-12-28') from public.recurring_task_template t where title = 'x' limit 1));
select pg_temp.chk('creates_on false on Dec 29 2026', (select not public.recurring_task_creates_on(t, date '2026-12-29') from public.recurring_task_template t where title = 'x' limit 1));
select (select count(*) from _r where not ok) as failed, (select count(*) from _r) as total;
select 'FAIL ' || label from _r where not ok;
