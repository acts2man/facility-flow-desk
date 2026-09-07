-- Minimal stand-in for the live schema, ONLY the objects
-- 20260907120000_ach_enrollment_inferred_from_payment.sql touches. Column
-- names, types and constraints copied from the live database on 2026-09-07.
create extension if not exists pgcrypto;

create table public.llc (
  id uuid primary key default gen_random_uuid(),
  llc_id text unique, name text, dba_name text, status text default 'active');
create table public.llc_sender (llc_id text, display_name text);

create table public.staff (
  id uuid primary key default gen_random_uuid(),
  first_name text, last_name text, payment_method text, payout_llc_override text,
  status text default 'active');

-- Exactly the live shape, including the two constraints the trigger leans on.
create table public.staff_llc_ach_enrollment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid references public.staff(id) on delete cascade,
  llc_id text references public.llc(llc_id),
  status text default 'pending',
  account_last4 text, bank_name text, payee_name_at_bank text,
  submitted_on date, approved_on date, notes text,
  created_at timestamptz default now(), updated_at timestamptz default now(),
  unique (staff_id, llc_id),
  check (status in ('active','pending','inactive')));

create table public.contractor_payment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, vendor_id uuid, llc_id text, facility_id uuid,
  period_start date, period_end date, pay_date date,
  method text check (method in ('ach','check','zelle','cash','other')),
  reference text, bank_account_id uuid, days numeric, rate numeric, gross numeric,
  adjustments_total numeric default 0, loan_deduction numeric default 0, net_amount numeric,
  payment_type text default 'contractor_payout', taxable_1099 boolean default true,
  check_register_id uuid,
  status text default 'recorded' check (status in ('recorded','cleared','voided')),
  source text default 'manual' check (source in ('manual','check_register_backfill','disbursement_backfill','payments_ui','batch')),
  notes text, entered_by text,
  created_at timestamptz default now(), updated_at timestamptz default now());

-- Verbatim from the live database.
CREATE OR REPLACE FUNCTION public.payout_llc_label(p_llc_id text)
 RETURNS text LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  SELECT COALESCE(NULLIF(btrim(ls.display_name),''), NULLIF(btrim(l.name),''), p_llc_id)
    FROM (SELECT p_llc_id AS llc_id) k
    LEFT JOIN llc l ON l.llc_id = k.llc_id
    LEFT JOIN llc_sender ls ON ls.llc_id = k.llc_id LIMIT 1; $function$;

-- The existing enrolment trigger is NOT loaded here (it reaches system_alert,
-- task, task_comment and user_profile). What matters for this proof is that
-- every change this migration makes to an enrolment row is an INSERT or an
-- UPDATE — never a DELETE — because that trigger fires on INSERT OR UPDATE
-- only. 02_behaviour.sql asserts the row count never drops.
