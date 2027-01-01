-- PROPOSAL (review-only; NOT in supabase/migrations, so nothing deploys it). CLAUDE.md section 0A applies:
-- the owner turns this into a migration PR with a real current-UTC version, and a human merges it.
--
-- Least-privilege read role for agents. Design rules:
--   1. The boundary is GRANTS, not settings. `default_transaction_read_only` is a speed bump: a session can
--      run `BEGIN READ WRITE`. It is set below only so accidents fail early.
--   2. Agents read curated views in schema agent_read, never base tables. Views list columns explicitly, so a
--      new sensitive column on a base table is NOT exposed automatically.
--   3. No PHI/PII/credential columns in any view (no SSN, DOB, health, income, bank, PIN, portal logins).
--   4. The login role is created in the Supabase dashboard (password never in git) and is a member of agent_ro.
--   5. IMPORTANT: PUBLIC has EXECUTE on functions by default, so agent_ro could call any SECURITY DEFINER write
--      RPC. 02_function_exposure_hardening.sql closes that. Until it is applied this role is NOT write-safe.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'agent_ro') then
    create role agent_ro nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit 3;
  end if;
end $$;

alter role agent_ro set default_transaction_read_only = on;
alter role agent_ro set statement_timeout = '10s';
alter role agent_ro set lock_timeout = '2s';
alter role agent_ro set idle_in_transaction_session_timeout = '15s';
alter role agent_ro set row_security = on;

create schema if not exists agent_read;
revoke all on schema agent_read from public;
grant usage on schema agent_read to agent_ro;

-- Curated views. Add more ONLY by a reviewed migration; each must list columns explicitly.
create or replace view agent_read.migration_ledger as
  select version, name, created_by from supabase_migrations.schema_migrations;   -- no `statements`

create or replace view agent_read.table_inventory as
  select table_schema, table_name, table_type from information_schema.tables
  where table_schema in ('public') ;

revoke all on all tables in schema agent_read from public;
grant select on all tables in schema agent_read to agent_ro;
alter default privileges in schema agent_read revoke all on tables from public;
