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

-- Read by the transportation Phase 5 migration (applied after the report migration).
create or replace function public.can_run_payout() returns boolean language sql stable as $$ select false $$;
create table public.user_profile (id uuid primary key, email text);
create table public.audit_log (id uuid primary key default gen_random_uuid(), occurred_at timestamptz not null default now(),
  actor_id uuid, actor_email text, actor_name text, source text not null, event_category text not null, action text not null,
  entity_type text, entity_id text, resident_id text, field_changes jsonb, ip_address text, user_agent text, notes text);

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
  w9_on_file boolean default false,  -- added 2026-10-13 (transportation Phase 1); read by Phase 5
  created_at timestamptz not null default now());

create table public.check_register (
  id uuid primary key default gen_random_uuid(),
  check_number text not null,
  llc_id text not null,
  vendor_id uuid references public.vendor(id),
  amount numeric not null,
  check_date date not null,
  status text not null default 'outstanding',
  check_type text not null default 'payment',
  created_at timestamptz not null default now());

create table public.contractor_payment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid references public.staff(id),
  vendor_id uuid references public.vendor(id),
  llc_id text not null,
  pay_date date not null,
  net_amount numeric(12,2) not null,
  gross numeric(12,2),
  loan_deduction numeric(12,2) default 0,
  taxable_1099 boolean not null default true,
  check_register_id uuid references public.check_register(id),
  status text not null default 'recorded');

-- ── Seed ─────────────────────────────────────────────────────────────────────
insert into public.llc (llc_id, name) values ('LLC-0001', 'Alpha Care LLC'), ('LLC-0002', 'Beta Homes LLC');

insert into public.staff (id, first_name, last_name) values
  ('00000000-0000-0000-0000-00000000000a', 'Ana', 'Worker'),
  ('00000000-0000-0000-0000-00000000000b', 'Dan', 'Driver');

-- A: a worker. Vendor linked to staff. NO 1099 type set yet, NO W-9.
insert into public.vendor (id, name, display_name, payee_type, is_1099, staff_id) values
  ('00000000-0000-0000-0000-0000000000a1', 'Ana Worker', 'Ana Worker', '1099_contractor', true, '00000000-0000-0000-0000-00000000000a');
-- B: a landlord. misc_rent, W-9 on file (set AFTER the migration adds the column).
insert into public.vendor (id, name, display_name, payee_type, is_1099, w9_url, w9_received_at, tax_id_type, tax_id_last4) values
  ('00000000-0000-0000-0000-0000000000b1', 'Oak Street Properties', 'Oak Street Properties', 'landlord', true, 'https://x/w9.pdf', '2026-01-15', 'ein', '4321');
-- C: a corporation paid by contractor check. Will be typed 'none'.
insert into public.vendor (id, name, display_name, payee_type, is_1099) values
  ('00000000-0000-0000-0000-0000000000c1', 'Big Corp Inc', 'Big Corp Inc', 'vendor_corporate', false);
-- D: a driver whose payouts were backfilled into the ledger WITHOUT
--    check_register_id, while the office also typed the same ACHs into the
--    register. Exercises the same-payee / same-day / same-amount suppression.
insert into public.vendor (id, name, display_name, payee_type, is_1099, staff_id) values
  ('00000000-0000-0000-0000-0000000000d1', 'Dan Driver', 'Dan Driver', '1099_contractor', true, '00000000-0000-0000-0000-00000000000b');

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
  ('00000000-0000-0000-0000-0000000000c2', '3001', 'LLC-0002', '00000000-0000-0000-0000-0000000000c1',  300, '2026-04-01', 'cleared', 'contractor'),
  -- D g1: same day + same amount as an UNLINKED backfill ledger row (via staff) → suppressed.
  ('00000000-0000-0000-0000-0000000000d2', 'ACH-D-0701', 'LLC-0001', '00000000-0000-0000-0000-0000000000d1', 260, '2026-07-01', 'cleared', 'contractor'),
  -- D g2: same day, DIFFERENT amount, no ledger row → genuinely separate, counts.
  ('00000000-0000-0000-0000-0000000000d3', 'ACH-D-0701b', 'LLC-0001', '00000000-0000-0000-0000-0000000000d1', 130, '2026-07-01', 'cleared', 'contractor'),
  -- D g3/g4: two IDENTICAL checks (same number, date, amount), NO ledger rows → both count.
  ('00000000-0000-0000-0000-0000000000d4', 'ACH-D-0805', 'LLC-0002', '00000000-0000-0000-0000-0000000000d1',  65, '2026-08-05', 'outstanding', 'contractor'),
  ('00000000-0000-0000-0000-0000000000d5', 'ACH-D-0805', 'LLC-0002', '00000000-0000-0000-0000-0000000000d1',  65, '2026-08-05', 'outstanding', 'contractor'),
  -- D g5/g6: two identical checks, ONE unlinked ledger row (by vendor_id) → exactly one suppressed.
  ('00000000-0000-0000-0000-0000000000d6', 'ACH-D-0902', 'LLC-0002', '00000000-0000-0000-0000-0000000000d1',  90, '2026-09-02', 'outstanding', 'contractor'),
  ('00000000-0000-0000-0000-0000000000d7', 'ACH-D-0902', 'LLC-0002', '00000000-0000-0000-0000-0000000000d1',  90, '2026-09-02', 'outstanding', 'contractor');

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
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'LLC-0001', '2025-12-19',  500.00, true,  null, 'recorded'),
  -- D: unlinked backfill row, NO vendor_id (matches g1 through vendor.staff_id).
  ('00000000-0000-0000-0000-00000000000b', null,                                   'LLC-0001', '2026-07-01',  260.00, true,  null, 'recorded'),
  -- D: unlinked row WITH vendor_id (matches ONE of g5/g6).
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000d1', 'LLC-0002', '2026-09-02',   90.00, true,  null, 'recorded');
