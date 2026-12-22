-- communication_thread, communication_message, communication_attachment, communication_contact: read and write need an active login that holds a functional role (can_file_incident_report()). anon, inactive and role-less logins: nothing.
-- Inbox visibility (supervisor / department / personal) is still enforced by the app's query scoping and filterThreadsByAccess(); per-department database rules are a later decision. Policies altered in place; nothing is dropped.
alter policy authenticated_all on public.communication_thread using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.communication_message using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.communication_attachment using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy authenticated_all on public.communication_contact using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
