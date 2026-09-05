-- Minimal stand-in for the live schema, ONLY the objects the loan migrations
-- touch. Column names and types copied from the live database on 2026-09-05.
create extension if not exists pgcrypto;
create schema if not exists auth;

-- auth.uid() — the tests set app.test_uid to impersonate an actor.
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('app.test_uid', true), '')::uuid;
$$;

create table public.user_profile (
  id uuid primary key default gen_random_uuid(),
  email text, first_name text, last_name text, role text,
  is_active boolean default true, department text, departments jsonb,
  created_at timestamptz default now());

create table public.llc (
  id uuid primary key default gen_random_uuid(),
  llc_id text unique, name text, dba_name text, status text default 'active');

create table public.facility (
  id uuid primary key default gen_random_uuid(),
  name text, llc_id text, home_number int);

create table public.staff (
  id uuid primary key default gen_random_uuid(),
  first_name text, last_name text, aka_names text[], pay_rate numeric,
  payment_method text, payout_llc_override text, status text default 'active');

create table public.pay_period (
  id uuid primary key default gen_random_uuid(),
  period_start date, period_end date, pay_date date, status text default 'open');

create table public.timecard (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, facility_id uuid, work_date date, status text,
  is_time_off boolean default false, pay_code text default 'regular',
  disbursement_batch_id uuid);

create table public.schedule_assignment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, facility_id uuid, service_date date, status text default 'scheduled');

create table public.disbursement_batch (
  id uuid primary key default gen_random_uuid(),
  period_start date, period_end date, llc_id text, status text,
  total_gross numeric, entry_count int, total_adjustments numeric, total_net numeric,
  approved_by uuid, approved_at timestamptz, closed_by uuid, closed_at timestamptz,
  created_at timestamptz default now());

create table public.disbursement_entry (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid references public.disbursement_batch(id),
  staff_id uuid, facility_id uuid, llc_id text, staff_name text,
  rate numeric, days_worked numeric, gross_disbursement numeric,
  adjustments_total numeric, net_disbursement numeric,
  payment_status text, created_at timestamptz default now());

create table public.staff_payroll_adjustment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, period_start date, period_end date, adjustment_type text,
  amount numeric, description text, llc_id text, applied boolean default false,
  applied_batch_id uuid, applied_at timestamptz, created_at timestamptz default now());

-- The loan tables, exactly as they are live BEFORE the new migrations.
create table public.staff_loan (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff(id),
  description text,
  original_principal numeric not null,
  installment_amount numeric not null,
  total_installments int not null,
  installments_paid int not null default 0,
  balance_remaining numeric not null,
  status text not null default 'active',
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  llc_id text);

create table public.staff_loan_installment (
  id uuid primary key default gen_random_uuid(),
  loan_id uuid not null references public.staff_loan(id) on delete cascade,
  staff_id uuid not null references public.staff(id) on delete cascade,
  period_start date not null, period_end date not null,
  amount numeric(12,2) not null,
  taken_on date not null default ((now() at time zone 'America/Los_Angeles')::date),
  notes text,
  created_at timestamptz not null default now(),
  unique (loan_id, period_start, period_end));

create table public.staff_loan_payment (
  id uuid primary key default gen_random_uuid(),
  loan_id uuid not null references public.staff_loan(id) on delete cascade,
  pay_period_end date, amount numeric not null, deducted_via text, note text,
  created_at timestamptz not null default now());

-- Gate + helpers the migrations call.
create or replace function public.has_finance_access() returns boolean
language sql stable as $$ select coalesce(current_setting('app.finance', true)::boolean, true) $$;

create or replace function public.assert_payout_run_access() returns void
language plpgsql stable as $$
begin
  if not public.has_finance_access() then
    raise exception 'Not authorized to change payout runs' using errcode='42501';
  end if;
end $$;

create or replace function public.payout_run_next_state(p_from text) returns text
language sql immutable as $$
  select case p_from when 'draft' then 'approved' when 'approved' then 'paid'
                     when 'paid' then 'closed' else null end $$;

create or replace function public.get_pay_period()
returns table (period_start date, period_end date) language sql stable as $$
  select p.period_start, p.period_end from pay_period p
  where (now() at time zone 'America/Los_Angeles')::date between p.period_start and p.period_end
  limit 1 $$;

-- The live definitions of the two functions the third migration replaces, so
-- the replacement is exercised against the same starting point production has.
create or replace function public.get_period_payout_preview(
  p_start date default null, p_end date default null)
returns table(out_staff_id uuid, worker text, aka text, paying_llc text, worked_at text,
  days bigint, rate numeric, gross numeric, loan_deduction numeric, adjustments numeric,
  net_payout numeric, payment_method text, rate_missing boolean, day_source text,
  llc_unassigned boolean, open_days integer, open_dates date[])
language plpgsql stable as $$ begin return; end $$;

create or replace function public.get_period_loan_attachment(p_start date, p_end date)
returns table (loan_id uuid, staff_id uuid, attached_llc_id text, amount numeric,
  llc_unassigned boolean) language sql stable as $$ select null::uuid, null::uuid, null::text, null::numeric, null::boolean where false $$;

create or replace function public.payout_run_close(p_batch_id uuid) returns jsonb
language plpgsql as $$ begin return '{}'::jsonb; end $$;

create table if not exists public.check_register (
  id uuid primary key default gen_random_uuid(), status text, voided_at timestamptz, voided_reason text);
create table if not exists public.contractor_payment (
  id uuid primary key default gen_random_uuid(), status text, notes text, net_amount numeric,
  check_register_id uuid, covered_timecard_ids uuid[], applied_adjustment_ids uuid[],
  loan_id uuid, loan_installment_id uuid);
create or replace function public.can_run_payout() returns boolean language sql stable as $$ select true $$;

create role anon; create role authenticated; create role service_role;
