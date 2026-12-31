-- Checks-to-cut list: send it to the accountant automatically at 11 AM Pacific
-- on the Wednesday of payout week (owner request 2026-12-30).
--
-- 1. get_period_payout_preview answers the service role.
--    The preview returns zero rows unless can_run_payout() is true for
--    auth.uid(). The scheduled send runs as the service role (no auth.uid()),
--    so the list always came back empty. One condition is added to the gate:
--    "or current_user = 'service_role'". The service role already bypasses row
--    security on every table this function reads, so no signed-in login gains
--    anything; every browser caller (role authenticated) gets exactly what it
--    got before. The rest of the body is the live body, untouched: the block
--    reads the live definition, refuses unless the gate text appears exactly
--    once, and replaces only that text. CREATE OR REPLACE keeps owner and grants.
--
-- 2. Cron 'payout-check-list-daily' moves from 14:05 UTC daily (inactive) to
--    18:00 and 19:00 UTC daily and is turned ON. The edge function acts only
--    when it is 11 AM Pacific (one of the two runs, PST or PDT) and only for a
--    pay period whose send day is today (sendDateFor in
--    supabase/functions/_shared/payoutCheckListRules.ts). A period is sent on
--    schedule at most once (payout_check_list_dispatch partial unique index).
--    To pause:
--      select cron.alter_job((select jobid from cron.job where jobname = 'payout-check-list-daily'), active := false);

set local lock_timeout = '3s';

do $$
declare
  v_old  constant text := 'if not (select public.can_run_payout()) then';
  v_new  constant text := 'if not ((select public.can_run_payout()) or current_user = ''service_role'') then';
  v_def  text;
  v_hits int;
begin
  select pg_get_functiondef('public.get_period_payout_preview(date,date)'::regprocedure) into v_def;
  if position(v_new in v_def) > 0 then
    raise notice 'get_period_payout_preview already answers the service role';
    return;
  end if;
  v_hits := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  if v_hits <> 1 then
    raise exception 'get_period_payout_preview gate found % times, expected exactly 1; not changed', v_hits;
  end if;
  execute replace(v_def, v_old, v_new);
end $$;

do $$
declare
  v_jobid bigint;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron')
     or not exists (select 1 from pg_extension where extname = 'pg_net') then
    raise notice 'pg_cron / pg_net not installed here; payout-check-list-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'payout-check-list-daily') then
    perform cron.unschedule('payout-check-list-daily');
  end if;
  v_jobid := cron.schedule(
    'payout-check-list-daily',
    '0 18,19 * * *',
    $job$
    select net.http_post(
      url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/send-payout-check-list',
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
  perform cron.alter_job(v_jobid, active := true);
end $$;
