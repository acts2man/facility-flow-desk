-- Minimal stand-in for the live schema: ONLY the objects get_outstanding_payouts,
-- get_period_payout_preview, payout_unsettled_days and payout_rate_at_home read.
-- Column names and types copied from the live database on 2026-09-19.
create extension if not exists pgcrypto;

create table public.llc (
  id uuid primary key default gen_random_uuid(),
  llc_id text unique, name text, dba_name text, status text default 'active');

create table public.llc_sender (
  id uuid primary key default gen_random_uuid(),
  llc_id text, display_name text, is_active boolean default true);

create table public.facility (
  id uuid primary key default gen_random_uuid(),
  name text, display_name text, llc_id text, home_number int);

create table public.staff (
  id uuid primary key default gen_random_uuid(),
  first_name text, last_name text, aka_names text[], pay_rate numeric,
  pay_rate_type text, payment_method text, payout_llc_override text,
  status text default 'active');

create table public.pay_period (
  id uuid primary key default gen_random_uuid(),
  period_start date, period_end date, pay_date date, status text default 'open');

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

-- THE TABLE AT THE HEART OF THIS SUITE. Duplicate ACTIVE rows per (staff, home)
-- exist live — 10 pairs across 8 people on 2026-09-19. Any rate expression that
-- joins this table directly fans out the day count, which is how one worker's
-- days were doubled into a real overpayment. The fixture carries two duplicate
-- shapes on purpose: same rate twice, and two DIFFERENT rates.
create table public.staff_role_assignment (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid, facility_id uuid, pay_rate numeric, pay_rate_type text,
  is_primary boolean default false, status text default 'active');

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

-- The preview reads the approved-timecard flag off this. Left unseeded, so
-- v_require is false and the day set is the one production uses today.
create table public.app_config (
  id uuid primary key default gen_random_uuid(),
  key text unique, value text);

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

-- Live text of payout_unsettled_days, the shared unsettled-day definition
-- extracted by #771 (20260910130000). A dependency here, not under test — this
-- suite is about the RATE. It is also the shape this change copies.
CREATE OR REPLACE FUNCTION public.payout_unsettled_days(p_start date, p_end date)
RETURNS TABLE (
  staff_id      uuid,
  llc_id        text,
  facility_id   uuid,
  service_date  date,
  scheduled     boolean,
  open_timecard boolean
)
LANGUAGE sql STABLE
AS $function$
WITH days AS (
  SELECT sa.staff_id, sa.facility_id, sa.service_date,
         true AS scheduled, false AS open_timecard
    FROM public.schedule_assignment sa
   WHERE sa.staff_id IS NOT NULL
     AND sa.facility_id IS NOT NULL
     AND sa.service_date BETWEEN p_start AND p_end
     AND sa.status <> 'cancelled'
     AND NOT EXISTS (
           SELECT 1 FROM public.timecard t
            WHERE t.staff_id = sa.staff_id
              AND t.facility_id = sa.facility_id
              AND t.work_date = sa.service_date
              AND t.status IN ('approved','paid'))
  UNION ALL
  SELECT t.staff_id, t.facility_id, t.work_date,
         false AS scheduled, true AS open_timecard
    FROM public.timecard t
   WHERE t.staff_id IS NOT NULL
     AND t.facility_id IS NOT NULL
     AND t.work_date BETWEEN p_start AND p_end
     AND COALESCE(t.status, '') NOT IN ('approved','paid')
)
SELECT d.staff_id,
       COALESCE(st.payout_llc_override, f.llc_id) AS llc_id,
       d.facility_id,
       d.service_date,
       bool_or(d.scheduled)     AS scheduled,
       bool_or(d.open_timecard) AS open_timecard
  FROM days d
  JOIN public.facility f ON f.id  = d.facility_id
  JOIN public.staff st   ON st.id = d.staff_id
 GROUP BY d.staff_id, COALESCE(st.payout_llc_override, f.llc_id),
          d.facility_id, d.service_date;
$function$;

-- The preview only reads period_start / period_end off this.
create or replace function public.get_pay_period()
returns table (period_start date, period_end date) language sql stable as $$
  select p.period_start, p.period_end from pay_period p
  where (now() at time zone 'America/Los_Angeles')::date between p.period_start and p.period_end
  limit 1 $$;

-- Carries a fingerprint of get_outstanding_payouts' ENTIRE result set from
-- 02_before_migration.sql across to 03_behaviour.sql (separate psql sessions,
-- so a temp table will not do). The claim being proved is the strong one:
-- Outstanding's output is not merely right after the change, it is UNCHANGED.
create table public.proof_snapshot (k text primary key, v text);

-- The migration's GRANT statements name these.
create role anon; create role authenticated; create role service_role;

-- ── Scenario ───────────────────────────────────────────────────────────────
-- One period, 08/22–09/04, entirely in the past. EVERY timecard below is
-- 'approved' and every worked day carries one, so open_days / days_unsettled
-- are 0 for everyone and nothing in this suite can be confused with the
-- unsettled-day guard (supabase/tests/payout_unsettled covers that).
--
-- Two homes, BOTH paying through LLC-0020, so a worker can hold two different
-- rates inside ONE payout row.
insert into llc (llc_id, name) values
  ('LLC-0020','Abounding Peace Elderly Care LLC');
insert into facility (id, name, display_name, llc_id, home_number) values
  ('11111111-0000-4000-8000-000000000020','#20 Abounding Peace Elderly Care II','Abounding Peace Elderly Care II','LLC-0020',20),
  ('11111111-0000-4000-8000-000000000021','#21 Abounding Peace Elderly Care III','Abounding Peace Elderly Care III','LLC-0020',21);
insert into pay_period (period_start, period_end, pay_date) values
  ('2026-08-22','2026-09-04','2026-09-11');

-- ROLE-ONLY — the reported case. Shanice Bryan started 09/09 and her $160 was
-- entered on her ROLE ASSIGNMENT at #20 on 09/15. staff.pay_rate is NULL.
-- The duplicate active row is the live shape: it must not double her days.
insert into staff (id, first_name, last_name, pay_rate, payment_method) values
  ('aaaaaaaa-0000-4000-8000-00000000000a','Roleonly','Test',null,'live_check');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, status) values
  ('aaaaaaaa-0000-4000-8000-00000000000a','11111111-0000-4000-8000-000000000020',160,'active'),
  ('aaaaaaaa-0000-4000-8000-00000000000a','11111111-0000-4000-8000-000000000020',160,'active');
insert into schedule_assignment (staff_id, facility_id, service_date) values
  ('aaaaaaaa-0000-4000-8000-00000000000a','11111111-0000-4000-8000-000000000020','2026-08-24'),
  ('aaaaaaaa-0000-4000-8000-00000000000a','11111111-0000-4000-8000-000000000020','2026-08-25');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-00000000000a','11111111-0000-4000-8000-000000000020','2026-08-24','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-00000000000a','11111111-0000-4000-8000-000000000020','2026-08-25','approved','regular');

-- BOTH — a rate on the staff record AND on the role assignment. The role
-- assignment wins: $175, never $100.
insert into staff (id, first_name, last_name, pay_rate, payment_method) values
  ('aaaaaaaa-0000-4000-8000-00000000000b','Both','Test',100,'direct_deposit');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, status) values
  ('aaaaaaaa-0000-4000-8000-00000000000b','11111111-0000-4000-8000-000000000020',175,'active');
insert into schedule_assignment (staff_id, facility_id, service_date) values
  ('aaaaaaaa-0000-4000-8000-00000000000b','11111111-0000-4000-8000-000000000020','2026-08-24'),
  ('aaaaaaaa-0000-4000-8000-00000000000b','11111111-0000-4000-8000-000000000020','2026-08-25');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-00000000000b','11111111-0000-4000-8000-000000000020','2026-08-24','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-00000000000b','11111111-0000-4000-8000-000000000020','2026-08-25','approved','regular');

-- NEITHER — no rate anywhere. Both functions must SAY SO rather than price the
-- days at nothing: rate NULL on both, rate_missing on the preview.
insert into staff (id, first_name, last_name, pay_rate, payment_method) values
  ('aaaaaaaa-0000-4000-8000-00000000000c','Neither','Test',null,'live_check');
insert into schedule_assignment (staff_id, facility_id, service_date) values
  ('aaaaaaaa-0000-4000-8000-00000000000c','11111111-0000-4000-8000-000000000020','2026-08-24'),
  ('aaaaaaaa-0000-4000-8000-00000000000c','11111111-0000-4000-8000-000000000020','2026-08-25');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-00000000000c','11111111-0000-4000-8000-000000000020','2026-08-24','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-00000000000c','11111111-0000-4000-8000-000000000020','2026-08-25','approved','regular');

-- STAFF-ONLY — the common case, and the one that must not regress: no role
-- assignment at all, $150 on the staff record.
insert into staff (id, first_name, last_name, pay_rate, payment_method) values
  ('aaaaaaaa-0000-4000-8000-00000000000d','Staffonly','Test',150,'live_check');
insert into schedule_assignment (staff_id, facility_id, service_date) values
  ('aaaaaaaa-0000-4000-8000-00000000000d','11111111-0000-4000-8000-000000000020','2026-08-24'),
  ('aaaaaaaa-0000-4000-8000-00000000000d','11111111-0000-4000-8000-000000000020','2026-08-25');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-00000000000d','11111111-0000-4000-8000-000000000020','2026-08-24','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-00000000000d','11111111-0000-4000-8000-000000000020','2026-08-25','approved','regular');

-- DUP-DIFFERENT — two ACTIVE role rows at the SAME home carrying DIFFERENT
-- rates, $160 and $180. One row out, and the tie-break is max(), which is what
-- get_outstanding_payouts has always done. 2 days, not 4.
insert into staff (id, first_name, last_name, pay_rate, payment_method) values
  ('aaaaaaaa-0000-4000-8000-00000000000e','Dupdiff','Test',null,'live_check');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, status) values
  ('aaaaaaaa-0000-4000-8000-00000000000e','11111111-0000-4000-8000-000000000020',160,'active'),
  ('aaaaaaaa-0000-4000-8000-00000000000e','11111111-0000-4000-8000-000000000020',180,'active');
insert into schedule_assignment (staff_id, facility_id, service_date) values
  ('aaaaaaaa-0000-4000-8000-00000000000e','11111111-0000-4000-8000-000000000020','2026-08-24'),
  ('aaaaaaaa-0000-4000-8000-00000000000e','11111111-0000-4000-8000-000000000020','2026-08-25');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-00000000000e','11111111-0000-4000-8000-000000000020','2026-08-24','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-00000000000e','11111111-0000-4000-8000-000000000020','2026-08-25','approved','regular');

-- TWO-HOMES — $200 at #20, $100 at #21, both paying through LLC-0020, one day
-- each. The rate now varies WITHIN a payout row, which it never could when the
-- preview read one staff-level number. Still ONE row: 2 days, gross $300,
-- rate $150.00 (the blended average), exactly as get_outstanding_payouts
-- reports it.
insert into staff (id, first_name, last_name, pay_rate, payment_method) values
  ('aaaaaaaa-0000-4000-8000-00000000000f','Twohomes','Test',null,'live_check');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, status) values
  ('aaaaaaaa-0000-4000-8000-00000000000f','11111111-0000-4000-8000-000000000020',200,'active'),
  ('aaaaaaaa-0000-4000-8000-00000000000f','11111111-0000-4000-8000-000000000021',100,'active');
insert into schedule_assignment (staff_id, facility_id, service_date) values
  ('aaaaaaaa-0000-4000-8000-00000000000f','11111111-0000-4000-8000-000000000020','2026-08-24'),
  ('aaaaaaaa-0000-4000-8000-00000000000f','11111111-0000-4000-8000-000000000021','2026-08-25');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-00000000000f','11111111-0000-4000-8000-000000000020','2026-08-24','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-00000000000f','11111111-0000-4000-8000-000000000021','2026-08-25','approved','regular');

-- INACTIVE-ROLE — a TERMINATED role row at $999 and $150 on the staff record.
-- The status filter is part of the definition: $150 wins, not $999.
insert into staff (id, first_name, last_name, pay_rate, payment_method) values
  ('aaaaaaaa-0000-4000-8000-000000000010','Inactive','Test',150,'live_check');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, status) values
  ('aaaaaaaa-0000-4000-8000-000000000010','11111111-0000-4000-8000-000000000020',999,'terminated');
insert into schedule_assignment (staff_id, facility_id, service_date) values
  ('aaaaaaaa-0000-4000-8000-000000000010','11111111-0000-4000-8000-000000000020','2026-08-24'),
  ('aaaaaaaa-0000-4000-8000-000000000010','11111111-0000-4000-8000-000000000020','2026-08-25');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-000000000010','11111111-0000-4000-8000-000000000020','2026-08-24','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-000000000010','11111111-0000-4000-8000-000000000020','2026-08-25','approved','regular');

-- NULL-RATE ROLE ROW — an active role assignment that exists but carries no
-- rate, and $120 on the staff record. max() over a NULL is NULL, so the
-- fallback still fires: $120, not "missing".
insert into staff (id, first_name, last_name, pay_rate, payment_method) values
  ('aaaaaaaa-0000-4000-8000-000000000011','Nullrole','Test',120,'live_check');
insert into staff_role_assignment (staff_id, facility_id, pay_rate, status) values
  ('aaaaaaaa-0000-4000-8000-000000000011','11111111-0000-4000-8000-000000000020',null,'active');
insert into schedule_assignment (staff_id, facility_id, service_date) values
  ('aaaaaaaa-0000-4000-8000-000000000011','11111111-0000-4000-8000-000000000020','2026-08-24'),
  ('aaaaaaaa-0000-4000-8000-000000000011','11111111-0000-4000-8000-000000000020','2026-08-25');
insert into timecard (staff_id, facility_id, work_date, status, pay_code) values
  ('aaaaaaaa-0000-4000-8000-000000000011','11111111-0000-4000-8000-000000000020','2026-08-24','approved','regular'),
  ('aaaaaaaa-0000-4000-8000-000000000011','11111111-0000-4000-8000-000000000020','2026-08-25','approved','regular');
