-- Minimal table shapes for apply_vendor_rules + the census split functions.
create role authenticated;
create or replace function public.has_finance_access() returns boolean language sql as $$ select true $$;
create table facility (id uuid primary key default gen_random_uuid(), name text, llc_id text, status text default 'active');
create table accounting_invoice (id uuid primary key default gen_random_uuid(), facility_id uuid, resident_id uuid,
  status text, is_soft_deleted boolean, period_start date, period_end date);
create table vendor_rule (id uuid primary key default gen_random_uuid(), active boolean default true, priority int default 100,
  match_pattern text, vendor_id uuid, category_id uuid, facility_id uuid, split_by_census boolean not null default false);
create table bank_transaction (id uuid primary key default gen_random_uuid(), llc_id text, amount numeric, direction text,
  status text default 'pending_coding', vendor_name text, description text, payee_vendor_id uuid, transaction_date date, updated_at timestamptz);
create table transaction_allocation (id uuid primary key default gen_random_uuid(), bank_transaction_id uuid, facility_id uuid,
  expense_category_id uuid, amount numeric, notes text);
