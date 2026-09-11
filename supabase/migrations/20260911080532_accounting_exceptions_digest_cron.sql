-- Daily Accounting Exceptions digest cron registration — copies the
-- payout-check-list-daily pattern exactly (net.http_post + vault secrets,
-- registered DISABLED, toggled only through the supported cron.alter_job API,
-- never a direct cron.job write per CLAUDE.md §0A rule 1).
--
-- pg_cron is UTC. '0 15 * * *' = 07:00 PDT (08:00 PST) — during PST (roughly
-- Nov-Mar) this fires at 8:00am Pacific instead of 7:00am, one hour later,
-- the same DST drift the payout-check-list-daily job already accepts and
-- documents. Left DISABLED until Troy reviews a test send.
--
--     -- preview without persisting or sending, as a Leadership user:
--     select public.accounting_exceptions_scan();
--     -- to enable after review:
--     select cron.alter_job((select jobid from cron.job where jobname = 'accounting-exceptions-digest-daily'), active := true);
--     -- to pause:
--     select cron.alter_job((select jobid from cron.job where jobname = 'accounting-exceptions-digest-daily'), active := false);

do $$
declare
  v_jobid bigint;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed here — accounting-exceptions-digest-daily not scheduled';
    return;
  end if;
  if not exists (select 1 from pg_extension where extname = 'pg_net') then
    raise notice 'pg_net is not installed here — accounting-exceptions-digest-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'accounting-exceptions-digest-daily') then
    perform cron.unschedule('accounting-exceptions-digest-daily');
  end if;
  v_jobid := cron.schedule(
    'accounting-exceptions-digest-daily',
    '0 15 * * *',
    $job$
    select net.http_post(
      url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/send-accounting-exceptions-digest',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || trim(both '<>' from
          (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key'))),
      body := jsonb_build_object(
        'mode', 'scheduled',
        'cron_token', trim(both '<>' from
          (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token'))),
      timeout_milliseconds := 110000);
    $job$
  );
  perform cron.alter_job(v_jobid, active := false);
end $$;
