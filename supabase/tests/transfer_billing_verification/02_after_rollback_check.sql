-- (d) After the rollback of 01_rollback_test.sql — every count must be zero.
-- Run this in a SEPARATE execute_sql call, outside any transaction.
select 'function'              as object, count(*)::text as live_count from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'create_transfer_billing_verification_task'
union all select 'trigger',  count(*)::text from pg_trigger t join pg_class c on c.oid = t.tgrelid
  where c.relname = 'move_history' and t.tgname = 'trg_transfer_billing_verification'
union all select 'index',    count(*)::text from pg_indexes
  where schemaname = 'public' and indexname = 'uq_task_transfer_billing_verification'
union all select 'tasks',    count(*)::text from public.task where task_type = 'transfer_billing_verification'
union all select 'task_events', count(*)::text from public.task_event e
  where e.detail like '%transfer billing verification%'
union all select 'alerts',   count(*)::text from public.system_alert
  where triggered_by_action = 'transfer_billing_verification'
union all select 'test facilities', count(*)::text from public.facility where name like 'ZZTBV %'
union all select 'test residents',  count(*)::text from public.resident where first_name = 'ZZTBV'
union all select 'test move_history', count(*)::text from public.move_history mh
  left join public.resident r on r.id = mh.resident_id where r.first_name = 'ZZTBV'
union all select 'move_history total (unchanged, expect 18)', count(*)::text from public.move_history
order by object;
