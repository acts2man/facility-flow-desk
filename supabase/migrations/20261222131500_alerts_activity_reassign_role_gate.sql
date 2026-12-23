-- system_alert, activity_log, task_reassignment_request: only an active login that holds a functional role.
-- Minimal gate: the screens write alerts addressed to other people and the client reads back the new row, so a
-- per-row limit needs a client change first (follow-up). Policies altered in place; the restrictive legal / licensing /
-- permit guards and the activity_log no-update / no-delete policies are untouched. Nothing is dropped.
-- Who can read and write: any active login with a functional role (can_file_incident_report()). anon: nothing.
alter policy authenticated_all on public.system_alert
  using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy activity_log_all on public.activity_log
  using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
alter policy task_reassignment_request_authenticated_all on public.task_reassignment_request
  using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
