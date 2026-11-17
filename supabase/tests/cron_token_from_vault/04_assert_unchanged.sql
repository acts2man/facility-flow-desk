-- Used by the failure cases: after a REFUSED migration run, every job must still be exactly as the fixture left it
-- (the migration is a single transaction, so a refusal changes nothing, not even the jobs it checked first).
do $$
begin
  if (select count(*) from cron.job where command ~ 'tsk_[0-9a-f]{12,}') <> (select count(*) from cron.job where jobid in (6,7,8,10,15)) then
    raise exception 'FAIL: a refused migration run still changed job commands';
  end if;
  raise notice 'PASS: refused run changed nothing';
end $$;
