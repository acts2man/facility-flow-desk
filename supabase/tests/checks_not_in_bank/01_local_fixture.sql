-- Minimal stand-ins for the live objects public.checks_not_in_bank_report reads, for a throwaway PostgreSQL
-- cluster (scripts/verify-checks-not-in-bank-sql.sh). Column names follow live (read 2026-12-30). Nothing here
-- runs on live. Initials only.
create role anon; create role authenticated; create role service_role;
create schema auth; grant usage on schema auth to public;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table user_profile (id uuid primary key, role text);
-- Gate stand-in: a bank-data seat is a user_profile with role 'money'.
create function can_use_billing_money_tables() returns boolean language sql stable as
  $$ select exists (select 1 from user_profile where id = auth.uid() and role = 'money') $$;
grant execute on function can_use_billing_money_tables() to authenticated;
create table facility (id uuid primary key, llc_id text, name text);
create table resident (id uuid primary key, first_name text, last_name text);
create table bank_transaction (
  id uuid primary key default gen_random_uuid(), llc_id text, transaction_date date, amount numeric,
  direction text, description text);
create table accounting_payment (
  id uuid primary key default gen_random_uuid(), llc_id text, facility_id uuid, resident_id uuid,
  amount numeric(12,2), payment_date date, method text default 'check', reference_number text,
  status text default 'completed', check_group_id uuid, bank_transaction_id uuid,
  cash_not_deposited boolean default false, attachment_urls text[], is_soft_deleted boolean default false);
create table pni_transaction (
  id uuid primary key default gen_random_uuid(), resident_id uuid, llc_id text, txn_type text, amount numeric,
  transaction_date date, reference_number text, receipt_url text, check_group_id uuid, payment_method text,
  bank_transaction_id uuid, voided_at timestamptz, deleted_at timestamptz, cash_not_deposited boolean default false);
create table bank_payment_match (id uuid primary key default gen_random_uuid(), bank_transaction_id uuid, payment_id uuid);
create table transaction_allocation (id uuid primary key default gen_random_uuid(), bank_transaction_id uuid, amount numeric);
grant select on all tables in schema public to authenticated;
insert into user_profile values ('00000000-0000-0000-0000-00000000000a','money'), ('00000000-0000-0000-0000-00000000000b','caregiver');
