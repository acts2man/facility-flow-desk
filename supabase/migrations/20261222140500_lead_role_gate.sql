-- lead: read and write need an active login that holds a functional role (can_file_incident_report()).
-- Who can read and write: any active role-holder. anon, inactive and role-less logins: nothing.
-- The duplicate-person guard trigger, lead_status_check and the tentative-hold triggers are unchanged. Policy altered in place; nothing dropped.
alter policy authenticated_all on public.lead
  using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
