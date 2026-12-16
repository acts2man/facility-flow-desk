-- Rollback for 20261216020000: puts cron job 33's command back as it was (no cron_token in the body). Leaves active as is.
do $$
declare v_jobid bigint;
begin
  select jobid into v_jobid from cron.job where jobname = 'send-collections-reminders-daily';
  if v_jobid is null then return; end if;
  perform cron.alter_job(v_jobid, command := $cmd$
  select net.http_post(
    url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/send-collections-reminders',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='service_role_key')),
    body := jsonb_build_object('dry_run', false, 'force_real', false, 'trigger', 'auto'),
    timeout_milliseconds := 110000);
$cmd$);
end
$$;
