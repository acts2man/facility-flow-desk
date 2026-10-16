-- (c) Run AFTER dry_run_a.sql / dry_run_b.sql. Every count must be 0.
select (select count(*) from pg_proc where proname = 'create_new_resident_billing_verification_task') as fn,
       (select count(*) from pg_trigger where tgname = 'trg_new_resident_billing_verification') as trg,
       (select count(*) from pg_indexes where indexname = 'uq_task_new_resident_billing_verification') as idx,
       (select count(*) from public.system_alert where context_key like 'dryrun_nrbv_%') as test_wizard_alerts,
       (select count(*) from public.task where task_type = 'new_resident_billing_verification') as tasks,
       (select count(*) from public.task_event e join public.task t on t.id = e.task_id where t.task_type = 'new_resident_billing_verification') as task_events,
       (select count(*) from public.system_alert where triggered_by_action = 'new_resident_billing_verification') as in_app_alerts;
