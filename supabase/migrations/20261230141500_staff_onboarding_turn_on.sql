-- Turn the staff onboarding task generator ON (owner decision 2026-12-29: the dry run listed
-- 16 home associations and 14 company onboardings, about 44 tasks, and the screen is live).
-- Switch on, daily job active, and one run now. A failure of the run never fails the deploy.
update public.overseer_rule set value = 'true'::jsonb where key = 'staff_onboarding_enabled';

do $$
begin
  perform cron.alter_job((select jobid from cron.job where jobname = 'staff-onboarding-sync-daily'), active := true);
exception when others then
  raise warning 'staff onboarding cron not activated: %', sqlerrm;
end $$;

do $$
begin
  perform count(*) from public.staff_onboarding_sync(false);
exception when others then
  raise warning 'staff onboarding first run failed: %', sqlerrm;
end $$;
