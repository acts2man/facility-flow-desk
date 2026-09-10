-- Minimal stand-in for the live schema: ONLY the objects get_outstanding_payouts,
-- get_period_payout_preview and payout_unsettled_days read. Column names and
-- types copied from the live database on 2026-09-10.
create extension if not exists pgcrypto;

create table public.llc (
  id uuid primary key default gen_random_uuid(),
  llc_id text unique, name text, dba_name text, status text default 'active');

-- payout_llc_label reads the sender's display name first.
create table public.llc_sender (
  id uuid primary key default gen_random_uuid(),
  llc_id text, display_name text, is_active boolean default true);

create table public.facility (
  id uuid primary key default gen_random_uuid(),
  name text, display_name text, llc_id text, home_number int);

create table public.staff (
  id uuid primary key default gen_random_uuid(),
  first_name text, last_name text, aka_names text[], pay_rate numeric,
  payment_method text, payout_llc_override text, status text default 'active');

create table public.pay_period (
  id uuid primary key default gen_random_uuid(),
  period_start date, period_end date, pay_date date, status text default 'open');

-- The live CHECK, verbatim: pending / approved / rejected / paid. NULL passes a
-- CHECK, so a NULL status is possible and the guard has to land it somewhere.
create table public.timecard (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, facility_id uuid, work_date date,
  status text default 'pending'
    constraint timecard_status_check
    check (status = any (array['pending','approved','rejected','paid'])),
  is_time_off boolean default false, pay_code text,
  pay_days numeric default 1.0, disbursement_batch_id uuid);

create table public.schedule_assignment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, facility_id uuid, service_date date, status text default 'scheduled');

-- Duplicate active rows per (staff, home) exist live; the function aggregates
-- them before joining. Two rows for one worker at one home below exercise it.
create table public.staff_role_assignment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, facility_id uuid, pay_rate numeric, status text default 'active');

create table public.staff_payroll_adjustment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, period_start date, period_end date, adjustment_type text,
  amount numeric, description text, llc_id text, applied boolean default false,
  service_date date, days_count numeric, created_at timestamptz default now());

create table public.staff_loan (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, llc_id text, status text default 'active',
  installment_amount numeric, balance_remaining numeric, first_period_start date);

create table public.staff_loan_installment (
  id uuid primary key default gen_random_uuid(),
  loan_id uuid, staff_id uuid, period_start date, period_end date, amount numeric);

create table public.staff_llc_ach_enrollment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, llc_id text, status text);

-- Live text of payout_llc_label (a dependency, not under test).
CREATE OR REPLACE FUNCTION public.payout_llc_label(p_llc_id text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(NULLIF(btrim(ls.display_name),''), NULLIF(btrim(l.name),''), p_llc_id)
    FROM (SELECT p_llc_id AS llc_id) k
    LEFT JOIN llc l ON l.llc_id = k.llc_id
    LEFT JOIN llc_sender ls ON ls.llc_id = k.llc_id LIMIT 1; $function$;

-- The preview only reads period_start / period_end off this.
create or replace function public.get_pay_period()
returns table (period_start date, period_end date) language sql stable as $$
  select p.period_start, p.period_end from pay_period p
  where (now() at time zone 'America/Los_Angeles')::date between p.period_start and p.period_end
  limit 1 $$;

-- The migration's GRANT statements name these.
create role anon; create role authenticated; create role service_role;

-- ── Scenario ───────────────────────────────────────────────────────────────
-- One period, 08/22–09/04. Two homes: #11 pays through LLC-0009, #6 through
-- LLC-0007. Three workers at $160/day.
insert into llc (llc_id, name) values
  ('LLC-0009','Loving Legacy Senior Care LLC'), ('LLC-0007','Legacy Senior Care LLC');
insert into facility (id, name, display_name, llc_id, home_number) values
  ('11111111-0000-4000-8000-000000000011','#11 Loving Legacy Senior Care II','Loving Legacy Senior Care II','LLC-0009',11),
  ('11111111-0000-4000-8000-000000000006','#6 Legacy Senior Care III','Legacy Senior Care III','LLC-0007',6);
insert into staff (id, first_name, last_name, pay_rate, payment_method) values
  ('aaaaaaaa-0000-4000-8000-000000000001','Jone','Test',160,'live_check'),
  ('aaaaaaaa-0000-4000-8000-000000000002','Rupeni','Test',160,'direct_deposit'),
  ('aaaaaaaa-0000-4000-8000-000000000003','Clean','Test',160,'live_check');
-- Duplicate active role rows for Jone at #11, as live data has.
insert into staff_role_assignment (staff_id, facility_id, pay_rate) values
  ('aaaaaaaa-0000-4000-8000-000000000001','11111111-0000-4000-8000-000000000011',160),
  ('aaaaaaaa-0000-4000-8000-000000000001','11111111-0000-4000-8000-000000000011',160);
insert into pay_period (period_start, period_end, pay_date) values
  ('2026-08-08','2026-08-21','2026-08-28'),
  ('2026-08-22','2026-09-04','2026-09-11'),
  ('2026-09-05','2026-09-18','2026-09-25');

-- JONE — the reported shape, three days at ONE home in ONE period:
--   08/25 scheduled + APPROVED timecard   → settled (and still owed)
--   08/26 scheduled + PAID timecard       → settled
--   08/27 scheduled + PENDING timecard    → unsettled
--   08/28 scheduled, NO timecard          → unsettled
insert into schedule_assignment (staff_id, facility_id, service_date) values
  ('aaaaaaaa-0000-4000-8000-000000000001','11111111-0000-4000-8000-000000000011','2026-08-25'),
  ('aaaaaaaa-0000-4000-8000-000000000001','11111111-0000-4000-8000-000000000011','2026-08-26'),
  ('aaaaaaaa-0000-4000-8000-000000000001','11111111-0000-4000-8000-000000000011','2026-08-27'),
  ('aaaaaaaa-0000-4000-8000-000000000001','11111111-0000-4000-8000-000000000011','2026-08-28');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-000000000001','11111111-0000-4000-8000-000000000011','2026-08-25','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-000000000001','11111111-0000-4000-8000-000000000011','2026-08-26','paid','regular'),
  ('aaaaaaaa-0000-4000-8000-000000000001','11111111-0000-4000-8000-000000000011','2026-08-27','pending',null);

-- RUPENI — the other statuses, and the cards the old schedule-driven test
-- could not see:
--   08/23 scheduled + APPROVED            → settled (and still owed)
--   08/29 scheduled + REJECTED            → unsettled (old and new)
--   08/30 NO schedule row + PENDING card  → unsettled (NEW — invisible before)
--   08/31 CANCELLED schedule + PENDING    → unsettled (NEW — invisible before)
--   09/01 scheduled + NULL-status card    → unsettled (old and new)
insert into schedule_assignment (staff_id, facility_id, service_date, status) values
  ('aaaaaaaa-0000-4000-8000-000000000002','11111111-0000-4000-8000-000000000011','2026-08-23','scheduled'),
  ('aaaaaaaa-0000-4000-8000-000000000002','11111111-0000-4000-8000-000000000011','2026-08-29','scheduled'),
  ('aaaaaaaa-0000-4000-8000-000000000002','11111111-0000-4000-8000-000000000011','2026-08-31','cancelled'),
  ('aaaaaaaa-0000-4000-8000-000000000002','11111111-0000-4000-8000-000000000011','2026-09-01','scheduled');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-000000000002','11111111-0000-4000-8000-000000000011','2026-08-23','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-000000000002','11111111-0000-4000-8000-000000000011','2026-08-29','rejected',null),
  ('aaaaaaaa-0000-4000-8000-000000000002','11111111-0000-4000-8000-000000000011','2026-08-30','pending',null),
  ('aaaaaaaa-0000-4000-8000-000000000002','11111111-0000-4000-8000-000000000011','2026-08-31','pending',null),
  ('aaaaaaaa-0000-4000-8000-000000000002','11111111-0000-4000-8000-000000000011','2026-09-01',null,null);

-- CLEAN — fully settled at #11 (payable), with an open day at #6 that belongs
-- to a DIFFERENT paying company and must not block the #11 row.
insert into schedule_assignment (staff_id, facility_id, service_date) values
  ('aaaaaaaa-0000-4000-8000-000000000003','11111111-0000-4000-8000-000000000011','2026-08-24'),
  ('aaaaaaaa-0000-4000-8000-000000000003','11111111-0000-4000-8000-000000000011','2026-08-25'),
  ('aaaaaaaa-0000-4000-8000-000000000003','11111111-0000-4000-8000-000000000006','2026-08-26');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-000000000003','11111111-0000-4000-8000-000000000011','2026-08-24','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-000000000003','11111111-0000-4000-8000-000000000011','2026-08-25','paid','regular');
