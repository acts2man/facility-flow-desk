-- Rollback for 20261207051500_overseer_duty_engine.sql. Apply by hand; it is not in supabase/migrations on purpose.
-- Removes only what that migration added. No other overseer rule, function, job or table is touched.

-- 1. stop the job (a no-op when it was never registered)
do $$
begin
  if to_regclass('cron.job') is not null and exists (select 1 from cron.job where jobname = 'overseer-duty-engine-daily') then
    perform cron.unschedule('overseer-duty-engine-daily');
  end if;
end $$;

-- 2. the engine and its helpers
drop function if exists public.overseer_duty_engine(boolean, date);
drop function if exists public.overseer__duty_homes(uuid);
drop function if exists public.overseer__duty_submitted(text, uuid, date);
drop function if exists public.overseer__duty_gate_key(text, text);
drop function if exists public.overseer__duty_gate(text);
drop function if exists public.overseer__duty_late_days(text);
drop function if exists public.overseer__duty_due(text, date);
drop function if exists public.overseer__duty_rule(text);
drop function if exists public.overseer__duty_enabled();

-- 3. the switch
delete from public.overseer_rule where key = 'duty_alerts_enabled';

-- Alerts the engine already created are kept as history. To close the ones still open instead, run by hand:
--   update public.system_alert set resolved_at = now(), resolved_by = 'rollback', resolved_notes = 'Duty alert engine removed.'
--    where alert_domain = 'overseer_duty' and resolved_at is null;
