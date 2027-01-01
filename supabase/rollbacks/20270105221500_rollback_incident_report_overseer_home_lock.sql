-- Rollback of 20270105221500_incident_report_overseer_home_lock.sql: puts incident_report back to its two permissive policies.
drop policy if exists incident_report_overseer_home_lock on public.incident_report;
drop function if exists public.overseer_incident_home_ok(text);
notify pgrst, 'reload schema';
