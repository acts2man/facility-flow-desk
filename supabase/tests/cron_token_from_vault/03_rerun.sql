-- Runs after the runner applies the migration a SECOND time: re-running must leave every command exactly as it was.
do $$
begin
  if exists (
    select 1 from cron.job j join test_snapshot s using (jobid) where j.command is distinct from s.command
  ) then
    raise exception 'FAIL: re-running the migration changed a job command';
  end if;
  if (select count(*) from cron.job) <> (select count(*) from test_snapshot) then
    raise exception 'FAIL: re-running the migration changed the number of jobs';
  end if;
  raise notice 'PASS 6: the migration is idempotent (second run changes nothing)';
end $$;
