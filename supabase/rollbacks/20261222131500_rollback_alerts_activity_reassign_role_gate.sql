alter policy authenticated_all on public.system_alert using (true) with check (true);
alter policy activity_log_all on public.activity_log using (true) with check (true);
alter policy task_reassignment_request_authenticated_all on public.task_reassignment_request using (true) with check (true);
