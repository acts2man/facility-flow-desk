-- Rollback for 20261216093000_overseer_filter_tasks_and_birthday_on.sql
-- Stops both jobs and removes the generator. Tasks already created are kept (they are history); the index stays with them.
begin;

do $$
begin
  if to_regclass('cron.job') is null then return; end if;
  perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'overseer-filter-tasks-daily';
  perform cron.alter_job(j.jobid, active := false) from cron.job j where j.jobname = 'birthday-heads-up-daily';
end $$;

drop function if exists public.generate_overseer_filter_tasks(boolean, date);

commit;
