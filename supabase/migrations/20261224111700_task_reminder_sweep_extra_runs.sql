-- Task reminder emails: four more runs a day, because one run can only send about 25.
--
-- Measured 2026-12-23: inside ONE task-reminder-sweep invocation, exactly 30 crm-send-messages calls get through and every
-- later one fails at once with "Failed to send a request to the Edge Function" (Dec 18, 21 and 22: 30 sent, then 38-49
-- failures). The function now sends at most 25 per run and records the rest as "deferred" (sent first by the next run;
-- a task already reminded today is skipped, so a repeat run never double-sends). These four jobs are the next runs.
--
-- Same command as task-reminder-sweep-daily (job 10); the token is read from Vault at run time and never written here.
-- cron.schedule with a name replaces a job of that name, so applying this twice changes nothing. Job 10 is not touched.
do $$
declare
  v_cmd constant text := $cmd$select net.http_post(
  url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/task-reminder-sweep',
  headers := '{"Content-Type":"application/json"}'::jsonb,
  body := jsonb_build_object('cron_token', trim(both '<>' from (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token'))));$cmd$;
begin
  perform cron.schedule('task-reminder-sweep-daily-2', '10 15 * * *', v_cmd);
  perform cron.schedule('task-reminder-sweep-daily-3', '20 15 * * *', v_cmd);
  perform cron.schedule('task-reminder-sweep-daily-4', '30 15 * * *', v_cmd);
  perform cron.schedule('task-reminder-sweep-daily-5', '40 15 * * *', v_cmd);
end
$$;
