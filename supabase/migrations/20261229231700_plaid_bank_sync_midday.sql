-- Plaid bank feed: a second daily sync at 18:17 UTC (10:17 AM Pacific in winter).
--
-- Why: the morning run (plaid-bank-sync-daily, 14:17 UTC) asks Plaid to refresh a login whose last bank update is
-- stale, but a refresh is asynchronous, so the rows it fetches were only read by the NEXT morning's run. Worse, the
-- refresh set Plaid's "last update" to ~14:17, so the next morning it looked a few seconds under the 24-hour stale
-- limit and no refresh was asked: Wells Fargo sent nothing new for Dec 28-29. The edge function now treats 12 hours
-- as stale, and this midday run reads what the morning refresh fetched (with an update under 12 hours old it asks
-- for no second refresh).
--
-- Same command as plaid-bank-sync-daily (sync_all, cron token from Vault). No table, policy, grant or function
-- changes. Re-applying replaces the job with the same schedule.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'plaid-bank-sync-midday') then
      perform cron.unschedule('plaid-bank-sync-midday');
    end if;
    perform cron.schedule('plaid-bank-sync-midday', '17 18 * * *', $cmd$
  select net.http_post(
    url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/plaid-bank',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='service_role_key')),
    body := jsonb_build_object('action', 'sync_all',
                               'cron_token', (select decrypted_secret from vault.decrypted_secrets where name='timesheet_cron_token')),
    timeout_milliseconds := 120000);
$cmd$);
  end if;
end
$$;
