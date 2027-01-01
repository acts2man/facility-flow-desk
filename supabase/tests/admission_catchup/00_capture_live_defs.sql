-- Capture the live definitions of the three functions BEFORE the migration
-- text runs, so 01_future_start_rollback_test.sql can print a line diff of
-- what the migration changed. Run inside the same transaction (see 01).
create temp table zz_old_defs as
select p.proname::text as proname,
       replace(pg_get_functiondef(p.oid), E'\r', '') as def
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in ('activate_resident', 'generate_admission_catchup_for_profile', 'compute_admission_catchup');
