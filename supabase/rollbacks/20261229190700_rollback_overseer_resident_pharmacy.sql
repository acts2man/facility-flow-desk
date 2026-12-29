-- Rollback for 20261229190700_overseer_resident_pharmacy.sql. Run by hand only, on the owner's OK.
-- Tasks already created stay (task rows are never deleted); they just stop updating.
do $$
begin
  if to_regclass('cron.job') is not null then
    perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'overseer-pharmacy-tasks-daily';
  end if;
end $$;
drop function if exists public.generate_overseer_pharmacy_tasks(boolean, date);
drop function if exists public.overseer_set_resident_pharmacy(uuid, uuid, text, text, text, text, text);
drop index if exists public.uq_task_overseer_pharmacy_once;
