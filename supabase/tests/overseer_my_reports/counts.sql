-- Read-only row counts for the live before/after comparison (run before and after the batch; the two answers must be identical).
select 'task' t, count(*) n from task union all select 'walkthrough', count(*) from walkthrough
union all select 'walkthrough_visit', count(*) from walkthrough_visit union all select 'walkthrough_answer', count(*) from walkthrough_answer
union all select 'scorecard', count(*) from scorecard union all select 'facility', count(*) from facility
union all select 'user_facility_access', count(*) from user_facility_access union all select 'functional_assignment', count(*) from functional_assignment
union all select 'user_profile', count(*) from user_profile union all select 'overseer_rule', count(*) from overseer_rule
union all select 'system_alert', count(*) from system_alert
union all select 'page_open.my_reports', (select count(*) from overseer_rule where key = 'page_open.my_reports' and value = '"false"'::jsonb)
union all select 'ledger', count(*) from supabase_migrations.schema_migrations
union all select 'my_reports_function_exists', count(*) from pg_proc where proname = 'overseer_my_reports'
union all select 'my_reports_start_week_row', count(*) from overseer_rule where key = 'my_reports_start_week';
