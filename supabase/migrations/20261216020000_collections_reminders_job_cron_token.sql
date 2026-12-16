-- Cron job 33 (send-collections-reminders-daily) gets a credential the function's caller gate accepts.
--
-- Since PR #1275 send-collections-reminders refuses the vault service_role JWT this job used to send (it is not
-- byte-equal to the function's own service key). The function now also accepts body.cron_token equal, in constant
-- time, to its CRON_TOKEN secret, the same scheme every other scheduler uses (Vault secret timesheet_cron_token).
--
-- This changes ONLY the job's command. The job stays exactly as active as it was (inactive on 2026-12-16): turning
-- it on is the owner's decision. The Authorization header is kept only so the gateway's verify_jwt lets the request
-- in; the function never accepts that JWT. The token is read from Vault at run time and never written here.
do $$
declare
  v_jobid bigint;
  v_active boolean;
begin
  select jobid, active into v_jobid, v_active from cron.job where jobname = 'send-collections-reminders-daily';
  if v_jobid is null then
    raise notice 'send-collections-reminders-daily not found; nothing changed';
    return;
  end if;

  perform cron.alter_job(
    v_jobid,
    command := $cmd$
  select net.http_post(
    url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/send-collections-reminders',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='service_role_key')),
    body := jsonb_build_object('dry_run', false, 'force_real', false, 'trigger', 'auto',
                               'cron_token', (select decrypted_secret from vault.decrypted_secrets where name='timesheet_cron_token')),
    timeout_milliseconds := 110000);
$cmd$);

  if (select active from cron.job where jobid = v_jobid) is distinct from v_active then
    raise exception 'send-collections-reminders-daily active flag changed; refusing';
  end if;
end
$$;
