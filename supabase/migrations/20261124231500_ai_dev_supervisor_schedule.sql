-- Registered but disabled until the supervisor's function is deployed
-- and the first authenticated invocation is verified. This schedule operates
-- independently of the administrator's browser.
do $setup$
declare
  v_jobid bigint;
begin
  if to_regprocedure('cron.schedule(text,text,text)') is null then
    raise notice 'pg_cron unavailable: supervisor schedule must be installed separately';
    return;
  end if;
  select jobid into v_jobid from cron.job where jobname = 'ai-dev-supervisor';
  if v_jobid is null then
    select cron.schedule(
      'ai-dev-supervisor',
      '*/5 * * * *',
      $command$
      select net.http_post(
        url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/ai-dev-supervisor',
        headers := '{"Content-Type":"application/json"}'::jsonb,
        body := jsonb_build_object(
          'cron_token',
          trim(both '<>' from (
            select decrypted_secret from vault.decrypted_secrets
            where name = 'timesheet_cron_token'
          ))
        ),
        timeout_milliseconds := 120000
      );
      $command$
    ) into v_jobid;
  end if;
  perform cron.alter_job(v_jobid, active := false);
end $setup$;
