-- Rollback for 20261204017000_past_due_timesheet_tasks.sql.
-- Removes the daily job, the generator, its due-date helper and the unique index. Tasks already created are LEFT ALONE (they are ordinary task rows with
-- task_type 'past_due_timesheets'); close them from the Tasks page if they are not wanted. Nothing else is touched.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from cron.job where jobname = 'past-due-timesheet-tasks-daily') then
    perform cron.unschedule('past-due-timesheet-tasks-daily');
  end if;
end $$;

drop function if exists public.generate_past_due_timesheet_tasks(boolean, date, timestamptz);
drop function if exists public.past_due_task_due_date(date);
drop index if exists public.uq_task_past_due_timesheets_once;
