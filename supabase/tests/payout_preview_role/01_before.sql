-- Role chain and the "before" picture for
-- 20261012033513_payout_preview_role_check.
--
-- Runs in the throwaway cluster from scripts/verify-payout-preview-role-sql.sh,
-- after the payout_rate fixture, the payout_rate_at_home migration and the live
-- get_period_payout_preview text (00_live_get_period_payout_preview.sql,
-- md5-checked). Touches nothing outside that cluster.
--
-- auth.uid() is Supabase's own definition (reads request.jwt.claims), and the
-- role chain functional_assignment -> _has_functional_role -> can_run_payout is
-- the live text, so every probe runs exactly as a PostgREST call would: as
-- `authenticated`, with one login's JWT claims set. get_period_payout_preview
-- is SECURITY INVOKER, so `authenticated` reads the tables itself; live, every
-- table it reads is open to authenticated (RLS `authenticated_all` or RLS off),
-- and the grant below reproduces that.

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
  ('a0000000-0000-0000-0000-000000000007','rsc@test'),
  ('a0000000-0000-0000-0000-000000000004','app@test'),
  ('a0000000-0000-0000-0000-000000000005','ed@test'),
  ('a0000000-0000-0000-0000-000000000006','om@test');
insert into functional_assignment (user_email, assigned_role, additional_roles) values
  ('cg@test','caregiver','[]'),
  ('am@test','accounting_manager','["resident_services_coordinator","placement_agent"]'),
  ('hd@test','home_director','[]'),
  ('rsc@test','resident_services_coordinator','[]'),
  ('app@test','app_manager','[]'),
  ('ed@test','executive_director','["operations"]'),
  ('om@test','office_manager','["resident_services_coordinator","placement_agent","accounting_manager"]');

-- Live ACL on the function before the migration:
-- {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
grant execute on function public.get_period_payout_preview(date, date) to public, anon, authenticated, service_role;
grant usage on schema public, auth to authenticated, anon, service_role;
grant select on all tables in schema public to authenticated, anon;
grant execute on all functions in schema public to authenticated;

-- ── Money in every column the leak exposes ─────────────────────────────────
insert into staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, llc_id, applied)
  values ('aaaaaaaa-0000-4000-8000-00000000000d','2026-08-22','2026-09-04','bonus',25,'LLC-0020',false);
insert into staff_loan (staff_id, llc_id, status, installment_amount, balance_remaining)
  values ('aaaaaaaa-0000-4000-8000-00000000000d','LLC-0020','active',50,200);

-- ── Probe: the function's output as one login, md5 + count ─────────────────
create or replace function public.pp_probe(p_uid uuid) returns jsonb
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, true);
  return jsonb_build_object(
    'tier',  public.can_run_payout(),
    'rows',  (select count(*) from public.get_period_payout_preview('2026-08-22','2026-09-04')),
    'md5',   (select md5(coalesce(string_agg(t::text, '|' order by t::text), ''))
                from public.get_period_payout_preview('2026-08-22','2026-09-04') t),
    'money', (select coalesce(sum(gross),0) + coalesce(sum(loan_deduction),0) + coalesce(sum(adjustments),0)
                from public.get_period_payout_preview('2026-08-22','2026-09-04')));
end $$;
grant execute on function public.pp_probe(uuid) to authenticated;

create table public.pp_logins (role text primary key, uid uuid);
insert into pp_logins values
  ('caregiver',                     'a0000000-0000-0000-0000-000000000001'),
  ('accounting_manager',            'a0000000-0000-0000-0000-000000000002'),
  ('home_director',                 'a0000000-0000-0000-0000-000000000003'),
  ('resident_services_coordinator', 'a0000000-0000-0000-0000-000000000007'),
  ('no_user',                       null),
  ('app_manager',                   'a0000000-0000-0000-0000-000000000004'),
  ('executive_director',            'a0000000-0000-0000-0000-000000000005'),
  ('office_manager',                'a0000000-0000-0000-0000-000000000006');
create table public.pp_result (phase text, role text, r jsonb, primary key (phase, role));
grant select on pp_logins to authenticated;
grant insert, select on pp_result to authenticated;

set role authenticated;
insert into pp_result select 'before', l.role, public.pp_probe(l.uid) from pp_logins l;
reset role;

select '--- before the migration (live text), as authenticated ---' as t;
select role, r->>'tier' as tier, r->>'rows' as rows, r->>'money' as money, r->>'md5' as md5
  from pp_result where phase = 'before' order by role;

do $$
declare n int; d int; m numeric;
begin
  select count(distinct r->>'md5'), min((r->>'rows')::int), min((r->>'money')::numeric)
    into d, n, m from pp_result where phase = 'before';
  if d <> 1 or n < 5 or m <= 0 then
    raise exception 'FAILED: the before picture is not the leak it should be (distinct md5 %, min rows %, money %)', d, n, m;
  end if;
  raise notice 'before: every login, caregiver and no-user included, gets the same % rows (the leak)', n;
end $$;

-- anon can call it today.
set role anon;
select count(*) as anon_rows_before from public.get_period_payout_preview('2026-08-22','2026-09-04');
reset role;
