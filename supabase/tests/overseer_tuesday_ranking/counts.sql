-- Read-only row counts for the live before/after comparison (run before and after the batch; the two answers must be identical).
select 'walkthrough' t, count(*) n from walkthrough union all select 'walkthrough_answer', count(*) from walkthrough_answer
union all select 'walkthrough_item', count(*) from walkthrough_item union all select 'facility', count(*) from facility
union all select 'user_facility_access', count(*) from user_facility_access union all select 'functional_assignment', count(*) from functional_assignment
union all select 'user_profile', count(*) from user_profile union all select 'overseer_rule', count(*) from overseer_rule
union all select 'mar_check', count(*) from mar_check union all select 'mar_check_issue', count(*) from mar_check_issue
union all select 'task', count(*) from task union all select 'system_alert', count(*) from system_alert
union all select 'ledger', count(*) from supabase_migrations.schema_migrations
union all select 'ranking_function_exists', count(*) from pg_proc where proname = 'overseer_tuesday_ranking';
