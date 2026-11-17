-- Behaviour proof for the cron_token_from_vault migration (runs AFTER the migration, on the throwaway cluster).
-- Every check raises an exception on failure; a clean run prints PASS notices only.

-- 1. No literal token is left in any job command, and the unrelated job is untouched.
do $$
begin
  if exists (select 1 from cron.job where command ~ 'tsk_[0-9a-f]{12,}') then
    raise exception 'FAIL: a cron job still carries a literal token';
  end if;
  if (select command from cron.job where jobid = 38) is distinct from 'select 1' then
    raise exception 'FAIL: the unrelated job was modified';
  end if;
  if (select count(*) from cron.job where command ilike '%timesheet_cron_token%') <> 5 then
    raise exception 'FAIL: expected exactly 5 jobs to read the Vault secret';
  end if;
  raise notice 'PASS 1: no literal left, 5 jobs read Vault, unrelated job untouched';
end $$;

-- 2. Schedules and active flags are unchanged.
do $$
begin
  if exists (select 1 from cron.job where jobid in (6,7,8,10,15) and not active) then
    raise exception 'FAIL: a job was deactivated';
  end if;
  if (select string_agg(jobid || ':' || schedule, ',' order by jobid) from cron.job where jobid in (6,7,8,10,15))
     is distinct from '6:0 * * * *,7:*/5 * * * *,8:*/2 * * * *,10:0 15 * * *,15:*/10 * * * *' then
    raise exception 'FAIL: a schedule changed';
  end if;
  raise notice 'PASS 2: schedules and active flags unchanged';
end $$;

-- 3. Same request after as before: URL, headers and body all identical (the token value is unchanged, only its source moved).
do $$
declare r record; n int := 0;
begin
  perform set_config('app.phase', 'after', false);
  for r in select jobname, command from cron.job where jobid <> 38 order by jobid loop
    perform set_config('app.job', r.jobname, false);
    execute r.command;
  end loop;
  for r in
    select b.jobname, (b.url = a.url) as same_url, (b.headers = a.headers) as same_headers, (b.body = a.body) as same_body
      from net.calls b join net.calls a on a.jobname = b.jobname and a.phase = 'after'
     where b.phase = 'before'
  loop
    n := n + 1;
    if not (r.same_url and r.same_headers and r.same_body) then
      raise exception 'FAIL: job % sends a different request after the migration (url %, headers %, body %)',
        r.jobname, r.same_url, r.same_headers, r.same_body;
    end if;
  end loop;
  if n <> 5 then raise exception 'FAIL: compared % jobs, expected 5', n; end if;
  raise notice 'PASS 3: all 5 jobs send an identical request (url, headers, body) before and after';
end $$;

-- 4. The drain job keeps its action; the payment-link job keeps its service-role Authorization header.
do $$
begin
  if (select body ->> 'action' from net.calls where phase = 'after' and jobname = 'drain-period-recaps') is distinct from 'drain' then
    raise exception 'FAIL: drain job lost its action';
  end if;
  if (select headers ->> 'Authorization' from net.calls where phase = 'after' and jobname = 'deactivate-paid-payment-links-10min')
     is distinct from 'Bearer fake-service-role-key-for-tests' then
    raise exception 'FAIL: payment-link job lost its Authorization header';
  end if;
  raise notice 'PASS 4: drain action and service-role Authorization preserved';
end $$;

-- 5. Rotation needs only the Vault value: change it and every job sends the NEW value on its next run.
do $$
declare r record; n int := 0;
begin
  update vault.decrypted_secrets set decrypted_secret = 'tsk_11111111111111111111111111111111new0' where name = 'timesheet_cron_token';
  perform set_config('app.phase', 'rotated', false);
  for r in select jobname, command from cron.job where jobid <> 38 order by jobid loop
    perform set_config('app.job', r.jobname, false);
    execute r.command;
  end loop;
  for r in select jobname, body ->> 'cron_token' as tok from net.calls where phase = 'rotated' loop
    n := n + 1;
    if r.tok is distinct from 'tsk_11111111111111111111111111111111new0' then
      raise exception 'FAIL: job % did not pick up the rotated secret', r.jobname;
    end if;
  end loop;
  if n <> 5 then raise exception 'FAIL: rotated run covered % jobs, expected 5', n; end if;
  if exists (select 1 from net.calls where phase = 'rotated' and body ->> 'cron_token' like '%fake') then
    raise exception 'FAIL: the old token was sent after rotation';
  end if;
  update vault.decrypted_secrets set decrypted_secret = 'tsk_00000000000000000000000000000000fake' where name = 'timesheet_cron_token';
  raise notice 'PASS 5: after changing only the Vault secret, all 5 jobs send the new value and none sends the old one';
end $$;

-- Snapshot for 03_rerun.sql: the runner applies the migration a second time and checks nothing changes.
create table test_snapshot as select jobid, command from cron.job;
