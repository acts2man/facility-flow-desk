-- Extra fixture for 20261007021931_unified_six_digit_pin.sql. Runs AFTER
-- supabase/tests/pin_locked_documents/01_fixture.sql (roles, auth.uid(),
-- pgcrypto, user_profile, functional_assignment, audit_log, is_exec(),
-- normalize_role(), the four test people).
--
-- Column lists below are the live ones the 15 functions touch
-- (information_schema on ntkmjjfjlipdqxkykrtw, 2026-10-07). has_finance_access()
-- is VERBATIM from live. After this file the runner loads the 15 live function
-- definitions from supabase/rollback/20261007_one_pin_live_functions_before.sql,
-- so the "before" state is production's, not a re-typing of it.
--
--   bash scripts/verify-one-pin-sql.sh

alter table user_profile
  add column updated_at timestamptz,
  add column ssn_pin_hash text,
  add column ssn_pin_attempts integer,
  add column ssn_pin_locked_until timestamptz,
  add column department text,
  add column departments jsonb;

create table finance_access_grant (user_id uuid, revoked_at timestamptz, starts_on date, expires_on date);

create table ssn_access_log (
  id uuid primary key default gen_random_uuid(), user_id uuid, user_email text, action text,
  resident_id uuid, staff_id uuid, policy_id uuid, document_id uuid, vendor_id uuid,
  success boolean, ip_address text, created_at timestamptz default now(), admin_personnel_id uuid);

create table credential_access_log (
  id uuid primary key default gen_random_uuid(), user_id uuid, user_email text, action text,
  target_table text, record_id uuid, facility_id uuid, success boolean default false,
  created_at timestamptz default now());

create table staff (id uuid primary key, tax_id_last4 text, tax_id_type text, updated_at timestamptz);
create table vendor (id uuid primary key, staff_id uuid, tax_id_encrypted text, tax_id_last4 text,
  tax_id_type text, updated_at timestamptz);
create table admin_personnel (id uuid primary key, ssn_encrypted text, ssn_last4 text,
  bank_account_encrypted text, bank_account_last4 text, bank_routing_encrypted text, bank_routing_last4 text);
create table facility_utility_account (id uuid primary key, facility_id uuid, password_encrypted text,
  password_last4 text, password_updated_at timestamptz, security_qa_encrypted text, security_qa_updated_at timestamptz);
create table facility_license (id uuid primary key, facility_id uuid, password_encrypted text,
  password_last4 text, password_updated_at timestamptz, security_qa_encrypted text, security_qa_updated_at timestamptz);

create schema vault;
create table vault.decrypted_secrets (name text, decrypted_secret text);
insert into vault.decrypted_secrets values ('ssn_enc_key', 'test-key-not-the-real-one');

CREATE OR REPLACE FUNCTION public.has_finance_access()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from user_profile up
    where up.id = auth.uid() and up.is_active
      and (up.role = 'admin'
           or up.department = 'accounting'
           or up.departments ? 'accounting')
  )
  or exists (
    select 1 from finance_access_grant g
    join user_profile up on up.id = g.user_id and up.is_active
    where g.user_id = auth.uid() and g.revoked_at is null
      and (now() at time zone 'America/Los_Angeles')::date between g.starts_on and g.expires_on
  );
$function$;

-- Live resolves unqualified crypt()/gen_salt() in the invoker functions
-- (set_ssn_pin, verify_ssn_pin) through the database search_path.
do $$ begin execute format('alter database %I set search_path = "$user", public, extensions', current_database()); end $$;
