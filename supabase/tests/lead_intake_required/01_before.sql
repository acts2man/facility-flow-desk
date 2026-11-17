-- PART 1 of 2 — run BEFORE the migration, in the same session/transaction.
-- Snapshots every existing lead (physical row version + content hash) and the
-- audit_log size, so 02_rollback_test.sql can prove the migration changed none
-- of them.
--
-- LIVE recipe (Supabase MCP execute_sql: paste the three parts between
-- "begin;" and "rollback;" in ONE call; the last SELECT is the result):
--   begin;
--   set local lock_timeout = '10s';
--   <this file>
--   <supabase/migrations/20261115230000_lead_intake_required.sql>
--   <supabase/tests/lead_intake_required/02_rollback_test.sql>
--   rollback;
-- Nothing persists. Local equivalent: scripts/verify-lead-intake-required-sql.sh.

create temp table zz_before as
  select id, xmin::text as xmin_txt, md5((to_jsonb(l) - 'payer_not_known')::text) as h
  from public.lead l;
create temp table zz_audit_before as
  select count(*) as n from public.audit_log where entity_type = 'lead';
