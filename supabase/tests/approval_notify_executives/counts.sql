-- Read-only. Run before and after the rolled-back batch; the three numbers (and the function check) must be identical.
select (select count(*) from public.system_alert) as system_alerts,
       (select count(*) from public.task) as tasks,
       (select count(*) from public.task_event) as task_events,
       to_regprocedure('public.task_approval_notify_executives(uuid)') is not null as function_exists;
