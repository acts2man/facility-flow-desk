-- Rollback for 20261215235000_security_records_and_logging.sql (NOT in supabase/migrations on purpose; run by hand
-- only on the owner's say-so, as a new forward migration or in the SQL editor).
--
-- The four record tables are NOT dropped here: once anyone has logged an incident, access review, BAA or risk
-- assessment, dropping them deletes that record. Removing them is a separate, explicit owner decision.
-- This rollback removes the automation, the logging triggers and the new functions, and reopens activity_log
-- to what it was (one FOR ALL true/true policy).
do $$
begin
  if exists (select 1 from cron.job where jobname = 'security-incident-clock') then
    perform cron.unschedule('security-incident-clock');
  end if;
end
$$;
drop trigger if exists trg_user_profile_security_audit on public.user_profile;
drop trigger if exists trg_functional_assignment_security_audit on public.functional_assignment;
drop trigger if exists trg_user_facility_access_security_audit on public.user_facility_access;
drop function if exists public.audit_account_security_event();
drop trigger if exists trg_security_incident_logged_notify on public.security_incident;
drop function if exists public.security_incident_logged_notify();
drop function if exists public.security_incident_clock_sweep(boolean);
drop function if exists public.record_resident_record_view(uuid, text);
drop function if exists public.security_access_report();
drop policy if exists activity_log_no_update on public.activity_log;
drop policy if exists activity_log_no_delete on public.activity_log;
grant truncate on table public.activity_log to authenticated;
drop index if exists public.audit_log_access_view_idx;
-- security_record_stamp(), security_incident_clock_fields(), security_notify_seats() and
-- security_alert_recipients() stay while the tables stay (the tables' triggers use the first two).
notify pgrst, 'reload schema';
