-- Behavioural proof of 20261012010553_rls_staff_loan_advances: worker advances
-- (staff_loan, staff_loan_installment and the three SECURITY DEFINER read
-- functions) are visible only to the can_run_payout() tier.
--
-- Runs in the throwaway cluster from scripts/verify-loan-sql.sh, AFTER
-- 02_behaviour.sql (whose loans it reuses) and after the RLS migration. It
-- touches nothing outside that cluster.
--
-- The fixture's can_run_payout() is a GUC stub. This file swaps in the live
-- chain (functional_assignment -> _has_functional_role -> can_run_payout, and
-- assert_payout_run_access calling can_run_payout), so the policy is tested
-- against the real role predicate, and every check runs as the `authenticated`
-- role exactly as PostgREST would (superuser postgres bypasses RLS).
--
-- What it proves:
--   1. caregiver / accounting_manager / home_director: 0 rows from both tables,
--      0 rows from get_loans_overview and get_staff_loans_detail,
--      get_loan_schedule refuses with 42501, and a direct INSERT is refused.
--   2. app_manager / executive_director / office_manager: exactly the rows
--      postgres sees, from the tables and all three functions.
--   3. payout_run_close (SECURITY INVOKER) still records the installment for a
--      tier caller under RLS, and is refused for a non-tier caller.

\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

-- ── Live role chain ────────────────────────────────────────────────────────
create table public.functional_assignment (
  id uuid primary key default gen_random_uuid(),
  user_email text, assigned_role text, additional_roles jsonb default '[]'::jsonb);

create or replace function public.normalize_role(r text) returns text
language sql immutable as $$ select lower(btrim(r)) $$;

-- Verbatim from live (2026-10-12).
CREATE OR REPLACE FUNCTION public._has_functional_role(p_roles text[])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  select exists (
    select 1
      from user_profile up
      join functional_assignment fa on fa.user_email = up.email
     where up.id = auth.uid()
       and (
         normalize_role(fa.assigned_role) = any(p_roles)
         or exists (
           select 1
             from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
            where normalize_role(ar) = any(p_roles)
         )
       )
  );
$function$;

create or replace function public.can_run_payout() returns boolean
language sql stable as $$
  SELECT public._has_functional_role(ARRAY['app_manager','executive_director','office_manager']); $$;

CREATE OR REPLACE FUNCTION public.assert_payout_run_access()
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to change payout runs' using errcode = '42501'; end if;
end; $function$;

-- One login per role. Ids are fixed so the checks below can name them.
insert into user_profile (id, email, role, is_active) values
  ('a0000000-0000-0000-0000-000000000001','cg@test','staff',true),
  ('a0000000-0000-0000-0000-000000000002','am@test','staff',true),
  ('a0000000-0000-0000-0000-000000000003','hd@test','staff',true),
  ('a0000000-0000-0000-0000-000000000004','app@test','staff',true),
  ('a0000000-0000-0000-0000-000000000005','ed@test','staff',true),
  ('a0000000-0000-0000-0000-000000000006','om@test','staff',true);
insert into functional_assignment (user_email, assigned_role, additional_roles) values
  ('cg@test','caregiver','[]'),
  -- accounting_manager with the same extra roles the live seat carries
  ('am@test','accounting_manager','["resident_services_coordinator","placement_agent"]'),
  ('hd@test','home_director','[]'),
  ('app@test','app_manager','[]'),
  ('ed@test','executive_director','["operations"]'),
  ('om@test','office_manager','["resident_services_coordinator","placement_agent","accounting_manager"]');

-- Supabase grants every public table and function to authenticated; mirror it
-- so the only thing gating the tables is the policy.
grant usage on schema public, auth to authenticated;
grant all on all tables in schema public to authenticated;
grant execute on all functions in schema public, auth to authenticated;

-- ── A second worker with a loan due in 09/19-10/02, for the close test ─────
insert into staff (id, first_name, last_name, pay_rate, payment_method)
  values ('b0000000-0000-0000-0000-000000000001','Rls','Worker',200,'direct_deposit');
insert into timecard (staff_id, facility_id, work_date, status)
  values ('b0000000-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','2026-09-22','approved');
select set_config('app.test_uid','a0000000-0000-0000-0000-000000000004', false);
select set_config('app.finance','true', false);
select staff_loan_create(
  'b0000000-0000-0000-0000-000000000001','LLC-A', 300, 100, 3,
  '2026-09-15','check','RLS-1', '2026-09-19', '2026-10-02', 'RLS test advance') ->> 'ok' as rls_loan_created;
insert into disbursement_batch (id, period_start, period_end, llc_id, status)
  values ('c0000000-0000-0000-0000-000000000001','2026-09-19','2026-10-02','LLC-A','paid'),
         ('c0000000-0000-0000-0000-000000000002','2026-09-19','2026-10-02','LLC-A','paid');
insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, net_disbursement, payment_status)
  values ('c0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001',
          '11111111-1111-1111-1111-111111111111','LLC-A', 100, 'sent'),
         ('c0000000-0000-0000-0000-000000000002','b0000000-0000-0000-0000-000000000001',
          '11111111-1111-1111-1111-111111111111','LLC-A', 100, 'sent');

-- ── What postgres (no RLS) sees: the expected answer for the tier ──────────
create table public.rls_expected as
select (select count(*) from staff_loan) as loans,
       (select count(*) from staff_loan_installment) as installments,
       (select count(*) from get_loans_overview()) as overview,
       (select md5(string_agg(t::text, '|' order by t.id)) from get_loans_overview() t) as overview_md5,
       (select count(*) from (select distinct staff_id from staff_loan) s, lateral get_staff_loans_detail(s.staff_id)) as detail,
       (select count(*) from staff_loan l, lateral get_loan_schedule(l.id)) as schedule;
create table public.rls_ids as select id as loan_id, staff_id from staff_loan;
grant select on public.rls_expected, public.rls_ids to authenticated;
select '--- expected (postgres, RLS bypassed) ---' as t;
select loans, installments, overview, detail, schedule from rls_expected;

-- ── The probe: run as `authenticated` for one login ────────────────────────
create or replace function public.rls_probe(p_uid uuid) returns jsonb
language plpgsql as $$
declare o jsonb; n int;
begin
  perform set_config('app.test_uid', p_uid::text, true);
  o := jsonb_build_object(
    'can_run_payout', can_run_payout(),
    'loans',          (select count(*) from staff_loan),
    'installments',   (select count(*) from staff_loan_installment),
    'overview',       (select count(*) from get_loans_overview()),
    'overview_md5',   (select md5(string_agg(t::text, '|' order by t.id)) from get_loans_overview() t),
    'detail',         (select count(*) from (select distinct staff_id from rls_ids) s, lateral get_staff_loans_detail(s.staff_id)));
  begin
    select count(*) into n from rls_ids r, lateral get_loan_schedule(r.loan_id);
    o := o || jsonb_build_object('schedule', n);
  exception when others then
    o := o || jsonb_build_object('schedule_error', SQLSTATE);
  end;
  begin
    insert into staff_loan (staff_id, original_principal, installment_amount, total_installments, balance_remaining)
    values ('33333333-3333-3333-3333-333333333333', 1, 1, 1, 1);
    o := o || jsonb_build_object('insert', 'allowed');
    raise exception 'undo' using errcode = 'P0099';
  exception
    when sqlstate 'P0099' then null;
    when others then o := o || jsonb_build_object('insert', SQLSTATE);
  end;
  return o;
end $$;
grant execute on function public.rls_probe(uuid) to authenticated;

select '--- per role, as authenticated ---' as t;
set role authenticated;
create temp table rls_result as
select v.role, public.rls_probe(v.uid) as r
  from (values
    ('caregiver',          'a0000000-0000-0000-0000-000000000001'::uuid),
    ('accounting_manager', 'a0000000-0000-0000-0000-000000000002'::uuid),
    ('home_director',      'a0000000-0000-0000-0000-000000000003'::uuid),
    ('app_manager',        'a0000000-0000-0000-0000-000000000004'::uuid),
    ('executive_director', 'a0000000-0000-0000-0000-000000000005'::uuid),
    ('office_manager',     'a0000000-0000-0000-0000-000000000006'::uuid)) v(role, uid);
reset role;

select role, r->>'can_run_payout' as tier, r->>'loans' as loans, r->>'installments' as inst,
       r->>'overview' as overview, r->>'detail' as detail,
       coalesce(r->>'schedule', 'refused ' || (r->>'schedule_error')) as schedule,
       r->>'insert' as direct_insert
  from rls_result order by role;

do $$
declare x record; e record;
begin
  select * into e from rls_expected;
  if e.loans < 2 or e.installments < 1 then
    raise exception 'FAILED: fixture has too little data to prove anything (% loans, % installments)', e.loans, e.installments;
  end if;
  for x in select role, r from rls_result loop
    if x.role in ('caregiver','accounting_manager','home_director') then
      if (x.r->>'can_run_payout')::boolean
         or (x.r->>'loans')::int <> 0 or (x.r->>'installments')::int <> 0
         or (x.r->>'overview')::int <> 0 or (x.r->>'detail')::int <> 0
         or x.r->>'schedule_error' is distinct from '42501'
         or x.r->>'insert' is distinct from '42501' then
        raise exception 'FAILED: % still reaches advances: %', x.role, x.r;
      end if;
    else
      if not (x.r->>'can_run_payout')::boolean
         or (x.r->>'loans')::int <> e.loans or (x.r->>'installments')::int <> e.installments
         or (x.r->>'overview')::int <> e.overview or x.r->>'overview_md5' <> e.overview_md5
         or (x.r->>'detail')::int <> e.detail or (x.r->>'schedule')::int <> e.schedule
         or x.r->>'insert' <> 'allowed' then
        raise exception 'FAILED: % lost access (expected %): %', x.role, row_to_json(e), x.r;
      end if;
    end if;
  end loop;
  raise notice 'RLS: non-tier logins see 0 advances and are refused; tier logins see exactly what postgres sees';
end $$;

-- ── payout_run_close (SECURITY INVOKER) under RLS ──────────────────────────
select '--- payout_run_close as authenticated ---' as t;
set role authenticated;
select set_config('app.test_uid','a0000000-0000-0000-0000-000000000001', false);
do $$
begin
  perform payout_run_close('c0000000-0000-0000-0000-000000000002');
  raise exception 'FAILED: a caregiver closed a payout run';
exception when sqlstate '42501' then
  raise notice 'caregiver: payout_run_close refused (42501)';
end $$;

select set_config('app.test_uid','a0000000-0000-0000-0000-000000000004', false);
select payout_run_close('c0000000-0000-0000-0000-000000000001') ->> 'loan_installments_recorded'
  as installments_recorded_by_app_manager;
reset role;

do $$
declare n int; bal numeric;
begin
  select count(*) into n from staff_loan_installment
   where staff_id = 'b0000000-0000-0000-0000-000000000001' and period_start = '2026-09-19';
  select balance_remaining into bal from staff_loan where staff_id = 'b0000000-0000-0000-0000-000000000001';
  if n <> 1 or bal <> 200 then
    raise exception 'FAILED: tier close under RLS recorded % installment(s), balance %', n, bal;
  end if;
  raise notice 'app_manager close under RLS recorded 1 installment; balance 300 -> %', bal;
end $$;
