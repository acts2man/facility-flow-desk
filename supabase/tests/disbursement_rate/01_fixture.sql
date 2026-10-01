-- Minimal stand-in for the live schema: ONLY the objects generate_disbursement_batch,
-- payout_rate_at_home and payout_rate_type_at_home read or write. Column names
-- and types copied from the live database on 2026-09-19.
create extension if not exists pgcrypto;

create table public.llc (
  id uuid primary key default gen_random_uuid(),
  llc_id text unique, name text, dba_name text, status text default 'active');

create table public.facility (
  id uuid primary key default gen_random_uuid(),
  name text, display_name text, llc_id text, home_number int,
  status text default 'active');

create table public.staff (
  id uuid primary key default gen_random_uuid(),
  first_name text, last_name text, aka_names text[], pay_rate numeric,
  pay_rate_type text, pay_frequency text, payment_method text,
  payout_llc_override text, assigned_facility_id uuid, status text default 'active');

create table public.timecard (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, facility_id uuid, work_date date,
  status text default 'pending'
    constraint timecard_status_check
    check (status = any (array['pending','approved','rejected','paid'])),
  is_time_off boolean default false, pay_code text,
  pay_days numeric default 1.0, disbursement_batch_id uuid);

-- THE TABLE AT THE HEART OF THIS SUITE. Duplicate ACTIVE rows per (staff, home)
-- exist live — 10 pairs across 8 people on 2026-09-19 — and 51 (staff, home)
-- pairs have an INACTIVE row and no active one, which the engine's unfiltered
-- join reads today.
create table public.staff_role_assignment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, facility_id uuid, pay_rate numeric, pay_rate_type text,
  is_primary boolean default false, status text default 'active');

create table public.staff_payroll_adjustment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, period_start date, period_end date, adjustment_type text,
  amount numeric, description text, approved_by text, llc_id text,
  applied boolean default false, taxable_1099 boolean default true,
  created_at timestamptz default now(), applied_batch_id uuid,
  applied_at timestamptz, days_count numeric, service_date date);

create table public.disbursement_batch (
  id uuid primary key default gen_random_uuid(),
  period_start date, period_end date, llc_id text, status text default 'draft',
  total_gross numeric default 0, entry_count int default 0, notes text,
  created_by text, created_at timestamptz default now(),
  updated_at timestamptz default now(), total_adjustments numeric default 0,
  total_net numeric default 0, approved_by uuid, approved_at timestamptz,
  closed_by uuid, closed_at timestamptz);

create table public.disbursement_entry (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid, staff_id uuid, facility_id uuid, llc_id text, staff_name text,
  pay_basis text, rate numeric, days_worked numeric,
  gross_disbursement numeric default 0, created_at timestamptz default now(),
  adjustments_total numeric default 0, net_disbursement numeric default 0,
  payout_class text default 'A', payment_method text, paid_date date,
  payment_reference text, payment_status text default 'pending', paid_by uuid,
  paid_at timestamptz, matched_bank_transaction_id uuid, payment_note text,
  check_register_id uuid, contractor_payment_id uuid, voided_at timestamptz,
  voided_reason text, reissued_from_entry_id uuid);

-- Live text of payout_paying_llc (a dependency, not under test).
CREATE OR REPLACE FUNCTION public.payout_paying_llc(p_staff_id uuid, p_facility_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT coalesce(st.payout_llc_override, f.llc_id)
    FROM facility f
    LEFT JOIN staff st ON st.id = p_staff_id
   WHERE f.id = p_facility_id;
$function$;

-- Live text of payout_rate_at_home, the shared rate definition shipped by #846
-- (20260919063500) and applied to production the same day. A DEPENDENCY here,
-- not under test: this suite is about the engine reading it. The migration
-- refuses to run at all if it is absent.
CREATE OR REPLACE FUNCTION public.payout_rate_at_home()
RETURNS TABLE (
  staff_id    uuid,
  facility_id uuid,
  pay_rate    numeric,
  rate_source text
)
LANGUAGE sql STABLE
AS $function$
WITH role_rate AS (
  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate
    FROM public.staff_role_assignment sra
   WHERE sra.status = 'active'
     AND sra.staff_id IS NOT NULL
     AND sra.facility_id IS NOT NULL
   GROUP BY sra.staff_id, sra.facility_id
)
SELECT st.id AS staff_id,
       f.id  AS facility_id,
       COALESCE(rr.pay_rate, st.pay_rate) AS pay_rate,
       CASE WHEN rr.pay_rate IS NOT NULL THEN 'role_assignment'
            WHEN st.pay_rate IS NOT NULL THEN 'staff'
            END AS rate_source
  FROM public.staff st
  CROSS JOIN public.facility f
  LEFT JOIN role_rate rr ON rr.staff_id = st.id AND rr.facility_id = f.id;
$function$;

-- Carries the dry-run fingerprint from 02_before_migration.sql across to
-- 03_behaviour.sql (separate psql sessions, so a temp table will not do).
create table public.proof_snapshot (k text primary key, v text);

-- The migration's GRANT statements name these.
create role anon; create role authenticated; create role service_role;

-- ── Scenario ───────────────────────────────────────────────────────────────
-- One period, 09/05–09/18, entirely in the past. Two homes, both paying through
-- LLC-0020. Each worker below isolates ONE of the four defects, plus controls
-- that must not move.
insert into llc (llc_id, name) values ('LLC-0020','Abounding Peace Elderly Care LLC');
insert into facility (id, name, display_name, llc_id, home_number) values
  ('11111111-0000-4000-8000-000000000020','#20 Abounding Peace Elderly Care II','Abounding Peace Elderly Care II','LLC-0020',20),
  ('11111111-0000-4000-8000-000000000021','#21 Abounding Peace Elderly Care III','Abounding Peace Elderly Care III','LLC-0020',21);

-- ── DEFECT 1: the daily branch has NO status filter ────────────────────────
-- $150 on the staff record, and a TERMINATED role row at $999. The engine's
-- unfiltered join reads the terminated row TODAY, so 2 days price at $1,998
-- instead of $300. 51 live (worker, home) pairs have exactly this shape.
insert into staff (id, first_name, last_name, pay_rate, pay_rate_type, payment_method) values
  ('aaaaaaaa-0000-4000-8000-0000000000a1','Inactiverate','Test',150,'daily','live_check');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, pay_rate_type, status) values
  ('aaaaaaaa-0000-4000-8000-0000000000a1','11111111-0000-4000-8000-000000000020',999,'daily','terminated');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-0000000000a1','11111111-0000-4000-8000-000000000020','2026-09-07','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-0000000000a1','11111111-0000-4000-8000-000000000020','2026-09-08','approved','regular');

-- ── DEFECT 2: a non-deterministic pick among duplicate ACTIVE rows ─────────
-- Two active rows at one home, $160 and $180. The engine's SELECT … INTO has no
-- aggregation and no ORDER BY, so which one prices the run is whichever the plan
-- returns first. The two payout screens use max() = $180. 2 days must be $360,
-- and the days must NOT double to 4.
insert into staff (id, first_name, last_name, pay_rate, pay_rate_type, payment_method) values
  ('aaaaaaaa-0000-4000-8000-0000000000a2','Dupactive','Test',null,'daily','live_check');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, pay_rate_type, status) values
  ('aaaaaaaa-0000-4000-8000-0000000000a2','11111111-0000-4000-8000-000000000020',160,'daily','active'),
  ('aaaaaaaa-0000-4000-8000-0000000000a2','11111111-0000-4000-8000-000000000020',180,'daily','active');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-0000000000a2','11111111-0000-4000-8000-000000000020','2026-09-07','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-0000000000a2','11111111-0000-4000-8000-000000000020','2026-09-08','approved','regular');

-- ── DEFECT 3: pay_rate_type off that same unfiltered row SKIPS the worker ──
-- $170/day on the staff record, marked 'daily'. A TERMINATED role row says
-- 'monthly'. The engine reads the terminated row, hits
-- `if coalesce(v_type,'daily') <> 'daily' then continue`, and the worker vanishes
-- from the run entirely — no line, no warning. They must be paid 2 × $170.
insert into staff (id, first_name, last_name, pay_rate, pay_rate_type, payment_method) values
  ('aaaaaaaa-0000-4000-8000-0000000000a3','Skipped','Test',170,'daily','live_check');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, pay_rate_type, status) values
  ('aaaaaaaa-0000-4000-8000-0000000000a3','11111111-0000-4000-8000-000000000020',null,'monthly','terminated');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-0000000000a3','11111111-0000-4000-8000-000000000020','2026-09-07','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-0000000000a3','11111111-0000-4000-8000-000000000020','2026-09-08','approved','regular');

-- ── DEFECT 4: the monthly branch joins the table directly ──────────────────
-- TWO active is_primary rows for one worker → TWO loop iterations → TWO
-- disbursement_entry rows → PAID TWICE. semimonthly halves the rate, so today
-- this worker gets $1,000 + $1,200 = $2,200 on two lines; they must get ONE
-- line of $1,200 (the higher-paid primary home, #21, × 0.5).
-- No timecards: pass 1 must not see them.
insert into staff (id, first_name, last_name, pay_rate, pay_rate_type, pay_frequency, payment_method, status) values
  ('aaaaaaaa-0000-4000-8000-0000000000a4','Monthlydouble','Test',null,'monthly','semimonthly','direct_deposit','active');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, pay_rate_type, is_primary, status) values
  ('aaaaaaaa-0000-4000-8000-0000000000a4','11111111-0000-4000-8000-000000000020',2000,'monthly',true,'active'),
  ('aaaaaaaa-0000-4000-8000-0000000000a4','11111111-0000-4000-8000-000000000021',2400,'monthly',true,'active');

-- ── CONTROL: the common path. Must not move by a cent. ─────────────────────
-- One active role row at $160 agreeing with the staff record, 3 days = $480.
insert into staff (id, first_name, last_name, pay_rate, pay_rate_type, payment_method) values
  ('aaaaaaaa-0000-4000-8000-0000000000a5','Control','Test',160,'daily','live_check');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, pay_rate_type, status) values
  ('aaaaaaaa-0000-4000-8000-0000000000a5','11111111-0000-4000-8000-000000000020',160,'daily','active');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-0000000000a5','11111111-0000-4000-8000-000000000020','2026-09-07','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-0000000000a5','11111111-0000-4000-8000-000000000020','2026-09-08','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-0000000000a5','11111111-0000-4000-8000-000000000020','2026-09-09','approved','regular');

-- ── CONTROL: rate ONLY on the role assignment (the #846 case). ─────────────
-- The engine already read sra.pay_rate, so this was never wrong here — it is a
-- control proving the helper returns the same number the inline coalesce did.
insert into staff (id, first_name, last_name, pay_rate, pay_rate_type, payment_method) values
  ('aaaaaaaa-0000-4000-8000-0000000000a6','Roleonly','Test',null,'daily','live_check');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, pay_rate_type, status) values
  ('aaaaaaaa-0000-4000-8000-0000000000a6','11111111-0000-4000-8000-000000000020',200,'daily','active');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-0000000000a6','11111111-0000-4000-8000-000000000020','2026-09-07','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-0000000000a6','11111111-0000-4000-8000-000000000020','2026-09-08','approved','regular');

-- ── CONTROL: pass 3, the adjustment-only line. Must survive untouched. ─────
-- No approved days anywhere, one unapplied positive adjustment at LLC-0020.
insert into staff (id, first_name, last_name, pay_rate, pay_rate_type, payment_method, assigned_facility_id) values
  ('aaaaaaaa-0000-4000-8000-0000000000a7','Adjonly','Test',160,'daily','live_check','11111111-0000-4000-8000-000000000020');
insert into staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, applied)
values ('aaaaaaaa-0000-4000-8000-0000000000a7','2026-09-05','2026-09-18','bonus',320,'Extra days payout','LLC-0020',false);

-- ── CONTROL: an adjustment that attaches to an EXISTING line. ─────────────
-- Control (a5) earns $480 at LLC-0020; this deduction must land on that line and
-- move its net to $430, exercising the fourth loop.
insert into staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, applied)
values ('aaaaaaaa-0000-4000-8000-0000000000a5','2026-09-05','2026-09-18','deduction',-50,'Advance repayment','LLC-0020',false);
