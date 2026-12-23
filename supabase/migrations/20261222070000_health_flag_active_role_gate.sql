-- Health flags: only an active login that holds a functional role may read or change them.
-- Owner decision (2026-12-16): every named office role plus overseers and caregivers, i.e. any active staff login with a role.
-- Reuses public.can_file_incident_report() (active login with a functional role). Policies altered in place; nothing dropped.
alter policy authenticated_all on public.health_flag
  using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.resident_health_flag
  using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
