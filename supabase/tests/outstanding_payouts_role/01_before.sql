-- Role chain and the "before" picture for
-- 20261012013412_outstanding_payouts_role_check.
--
-- Runs in the throwaway cluster from scripts/verify-outstanding-payouts-role-sql.sh,
-- after the payout_rate fixture, the payout_rate_at_home migration and the live
-- get_outstanding_payouts text (00_live_get_outstanding_payouts.sql, md5-checked).
-- Touches nothing outside that cluster.
--
-- auth.uid() is Supabase's own definition (reads request.jwt.claims), and the
-- role chain functional_assignment -> _has_functional_role -> can_run_payout is
-- the live text, so every probe runs exactly as a PostgREST call would: as
-- `authenticated`, with one login's JWT claims set.

\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

-- ── auth.uid() as Supabase defines it ──────────────────────────────────────
create schema if not exists auth;
create or replace function auth.uid() returns uuid
language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid $$;

-- ── Live role chain (2026-10-12) ───────────────────────────────────────────
create table public.user_profile (id uuid primary key, email text);
create table public.functional_assignment (
  id uuid primary key default gen_random_uuid(),
  user_email text, assigned_role text, additional_roles jsonb default '[]'::jsonb);

create or replace function public.normalize_role(r text) returns text
language sql immutable as $$ select lower(btrim(r)) $$;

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

CREATE OR REPLACE FUNCTION public.can_run_payout()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT public._has_functional_role(ARRAY['app_manager','executive_director','office_manager']); $function$;

insert into user_profile (id, email) values
  ('a0000000-0000-0000-0000-000000000001','cg@test'),
  ('a0000000-0000-0000-0000-000000000002','am@test'),
  ('a0000000-0000-0000-0000-000000000003','hd@test'),
  ('a0000000-0000-0000-0000-000000000004','app@test'),
  ('a0000000-0000-0000-0000-000000000005','ed@test'),
  ('a0000000-0000-0000-0000-000000000006','om@test');
insert into functional_assignment (user_email, assigned_role, additional_roles) values
  ('cg@test','caregiver','[]'),
  ('am@test','accounting_manager','["resident_services_coordinator","placement_agent"]'),
  ('hd@test','home_director','[]'),
  ('app@test','app_manager','[]'),
  ('ed@test','executive_director','["operations"]'),
  ('om@test','office_manager','["resident_services_coordinator","placement_agent","accounting_manager"]');

-- Live grants on the function: postgres, authenticated, service_role. Nothing
-- for PUBLIC or anon.
revoke all on function public.get_outstanding_payouts(text, uuid) from public;
grant execute on function public.get_outstanding_payouts(text, uuid) to authenticated, service_role;
grant usage on schema public, auth to authenticated, anon, service_role;

-- ── Money in every column the leak exposes ─────────────────────────────────
insert into staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, llc_id, applied)
  values ('aaaaaaaa-0000-4000-8000-00000000000d','2026-08-22','2026-09-04','bonus',25,'LLC-0020',false);
insert into staff_loan (staff_id, llc_id, status, installment_amount, balance_remaining)
  values ('aaaaaaaa-0000-4000-8000-00000000000d','LLC-0020','active',50,200);

-- ── Probe: the function's output as one login, md5 + count ─────────────────
create or replace function public.op_probe(p_uid uuid) returns jsonb
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, true);
  return jsonb_build_object(
    'tier',  public.can_run_payout(),
    'rows',  (select count(*) from public.get_outstanding_payouts()),
    'md5',   (select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) from public.get_outstanding_payouts() t),
    'one',   (select count(*) from public.get_outstanding_payouts('LLC-0020', 'aaaaaaaa-0000-4000-8000-00000000000d')),
    'money', (select sum(gross) + sum(unapplied_adjustments) + sum(open_loan_installment) from public.get_outstanding_payouts()));
end $$;
grant execute on function public.op_probe(uuid) to authenticated;

create table public.op_logins (role text primary key, uid uuid);
insert into op_logins values
  ('caregiver',          'a0000000-0000-0000-0000-000000000001'),
  ('accounting_manager', 'a0000000-0000-0000-0000-000000000002'),
  ('home_director',      'a0000000-0000-0000-0000-000000000003'),
  ('app_manager',        'a0000000-0000-0000-0000-000000000004'),
  ('executive_director', 'a0000000-0000-0000-0000-000000000005'),
  ('office_manager',     'a0000000-0000-0000-0000-000000000006');
create table public.op_result (phase text, role text, r jsonb, primary key (phase, role));
grant select on op_logins to authenticated;
grant insert, select on op_result to authenticated;

set role authenticated;
insert into op_result select 'before', l.role, public.op_probe(l.uid) from op_logins l;
reset role;

select '--- before the migration (live text), as authenticated ---' as t;
select role, r->>'tier' as tier, r->>'rows' as rows, r->>'one' as one_worker, r->>'money' as money, r->>'md5' as md5
  from op_result where phase = 'before' order by role;

do $$
declare n int; d int; m numeric;
begin
  select count(distinct r->>'md5'), min((r->>'rows')::int), min((r->>'money')::numeric)
    into d, n, m from op_result where phase = 'before';
  if d <> 1 or n < 5 or m <= 0 then
    raise exception 'FAILED: the before picture is not the leak it should be (distinct md5 %, min rows %, money %)', d, n, m;
  end if;
  raise notice 'before: every login, caregiver included, gets the same % rows (the leak)', n;
end $$;
