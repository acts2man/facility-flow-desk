-- Minimal shapes of the tables 20261002194233_vendor_form_1099_type_and_report.sql
-- reads (only the columns it touches), plus the roles its GRANT/REVOKE name and
-- a has_finance_access() stub the tests can flip. Nothing here touches the live
-- database. Column names and types copied from the live database on 2026-10-02.
\set ON_ERROR_STOP on

create extension if not exists pgcrypto;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

-- Gate the report calls. Tests set app.finance = 'off' to prove the deny path.
create or replace function public.has_finance_access() returns boolean
language sql stable as $$ select coalesce(current_setting('app.finance', true)::boolean, true) $$;

create table public.llc (
  id uuid primary key default gen_random_uuid(),
  llc_id text unique, name text);

create table public.staff (
  id uuid primary key default gen_random_uuid(),
  first_name text, last_name text);

-- vendor BEFORE the migration: no form_1099_type column. The migration adds it.
create table public.vendor (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  display_name text,
  payee_type text,
  is_1099 boolean not null default false,
  is_active boolean default true,
  staff_id uuid references public.staff(id),
  w9_url text, w9_received_at date,
  tax_id_type text, tax_id_last4 text,
  created_at timestamptz not null default now());

create table public.check_register (
  id uuid primary key default gen_random_uuid(),
  check_number text not null,
  llc_id text not null,
  vendor_id uuid references public.vendor(id),
  amount numeric not null,
  check_date date not null,
  status text not null default 'outstanding',
  check_type text not null default 'payment');

create table public.contractor_payment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid references public.staff(id),
  vendor_id uuid references public.vendor(id),
  llc_id text not null,
  pay_date date not null,
  net_amount numeric(12,2) not null,
  taxable_1099 boolean not null default true,
  check_register_id uuid references public.check_register(id),
  status text not null default 'recorded');

-- ── Seed ─────────────────────────────────────────────────────────────────────
insert into public.llc (llc_id, name) values ('LLC-0001', 'Alpha Care LLC'), ('LLC-0002', 'Beta Homes LLC');

insert into public.staff (id, first_name, last_name) values
  ('00000000-0000-0000-0000-00000000000a', 'Ana', 'Worker');

-- A: a worker. Vendor linked to staff. NO 1099 type set yet, NO W-9.
insert into public.vendor (id, name, display_name, payee_type, is_1099, staff_id) values
  ('00000000-0000-0000-0000-0000000000a1', 'Ana Worker', 'Ana Worker', '1099_contractor', true, '00000000-0000-0000-0000-00000000000a');
-- B: a landlord. misc_rent, W-9 on file (set AFTER the migration adds the column).
insert into public.vendor (id, name, display_name, payee_type, is_1099, w9_url, w9_received_at, tax_id_type, tax_id_last4) values
  ('00000000-0000-0000-0000-0000000000b1', 'Oak Street Properties', 'Oak Street Properties', 'landlord', true, 'https://x/w9.pdf', '2026-01-15', 'ein', '4321');
-- C: a corporation paid by contractor check. Will be typed 'none'.
insert into public.vendor (id, name, display_name, payee_type, is_1099) values
  ('00000000-0000-0000-0000-0000000000c1', 'Big Corp Inc', 'Big Corp Inc', 'vendor_corporate', false);

-- Register rows -----------------------------------------------------------------
insert into public.check_register (id, check_number, llc_id, vendor_id, amount, check_date, status, check_type) values
  -- A: a payout-run check that ALSO has a ledger row → must count ONCE (via the ledger).
  ('00000000-0000-0000-0000-0000000000e1', '1001', 'LLC-0001', '00000000-0000-0000-0000-0000000000a1', 1500, '2026-03-06', 'cleared', 'contractor'),
  -- A: a hand-typed contractor check with NO ledger row → counts from the register.
  ('00000000-0000-0000-0000-0000000000e2', '1002', 'LLC-0002', '00000000-0000-0000-0000-0000000000a1',  400, '2026-05-01', 'outstanding', 'contractor'),
  -- A: a voided contractor check → excluded.
  ('00000000-0000-0000-0000-0000000000e3', '1003', 'LLC-0001', '00000000-0000-0000-0000-0000000000a1', 9999, '2026-05-02', 'void', 'contractor'),
  -- A: a non-contractor check (resident payment, wrong type) → excluded.
  ('00000000-0000-0000-0000-0000000000e4', '1004', 'LLC-0001', '00000000-0000-0000-0000-0000000000a1', 5000, '2026-05-03', 'cleared', 'payment'),
  -- B: rent checks 2026: 1200 + 900 = 2100 (≥ $2,000) + one void 5000 (excluded).
  ('00000000-0000-0000-0000-0000000000f1', '2001', 'LLC-0001', '00000000-0000-0000-0000-0000000000b1', 1200, '2026-01-05', 'cleared', 'contractor'),
  ('00000000-0000-0000-0000-0000000000f2', '2002', 'LLC-0001', '00000000-0000-0000-0000-0000000000b1',  900, '2026-02-05', 'cleared', 'contractor'),
  ('00000000-0000-0000-0000-0000000000f3', '2003', 'LLC-0001', '00000000-0000-0000-0000-0000000000b1', 5000, '2026-02-06', 'void',    'contractor'),
  -- B: rent in 2025: 700 (≥ $600 under the old floor).
  ('00000000-0000-0000-0000-0000000000f4', '2004', 'LLC-0001', '00000000-0000-0000-0000-0000000000b1',  700, '2025-11-05', 'cleared', 'contractor'),
  -- C: a contractor check to a corporation → form 'none', 300.
  ('00000000-0000-0000-0000-0000000000c2', '3001', 'LLC-0002', '00000000-0000-0000-0000-0000000000c1',  300, '2026-04-01', 'cleared', 'contractor');

-- Ledger rows ---------------------------------------------------------------------
insert into public.contractor_payment (staff_id, vendor_id, llc_id, pay_date, net_amount, taxable_1099, check_register_id, status) values
  -- A: the payout-run payment behind check 1001 (vendor_id set).
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'LLC-0001', '2026-03-06', 1500.00, true,  '00000000-0000-0000-0000-0000000000e1', 'recorded'),
  -- A: a backfilled row with NO vendor_id → resolves through vendor.staff_id.
  ('00000000-0000-0000-0000-00000000000a', null,                                   'LLC-0002', '2026-06-12',  250.00, true,  null, 'cleared'),
  -- A: a repayable advance → not income, excluded.
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'LLC-0001', '2026-06-13', 1000.00, false, null, 'recorded'),
  -- A: a voided payment → excluded.
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'LLC-0001', '2026-06-14',  777.00, true,  null, 'voided'),
  -- A: 2025 pay: 500 (< $600) → below the old floor.
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'LLC-0001', '2025-12-19',  500.00, true,  null, 'recorded');
