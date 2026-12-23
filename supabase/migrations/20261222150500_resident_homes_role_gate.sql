-- resident_homes_role_gate: read and write need an active login that holds a functional role (can_file_incident_report()). anon, inactive and role-less logins: nothing.
-- Policies altered in place; restrictive guards and triggers are unchanged; nothing is dropped. Finer per-role limits are a later owner decision.
alter policy authenticated_all on public.assignment using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.bed using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.bed_lease_facility using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.care_home using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.facility using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy facility_document_authenticated_all on public.facility_document using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy insurance_policy_authenticated_all on public.insurance_policy using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.resident using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.resident_alert using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.resident_billing_flag using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.resident_document using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.resident_hold_event using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.room using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
