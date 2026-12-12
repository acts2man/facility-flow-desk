-- Throwaway model of public.facility_lease exactly as live stands BEFORE 20261212191500 (read from live 2026-12-02, read-only selects):
--   26 columns with their live types / defaults / NOT NULLs, PK, FK to facility ON DELETE CASCADE, the two live indexes, the BEFORE UPDATE
--   set_updated_at trigger (stub body: the real one just stamps updated_at), CHECKs status / payment_method, RLS on, ONE policy
--   facility_lease_authenticated_all (FOR ALL TO authenticated, true / true), grants authenticated=arwd, service_role=arwdDxtm, anon/PUBLIC none.
-- REAL, copied from live (md5(prosrc) is asserted equal to the live value in 01_proof.sql, so "real" is checked, not claimed):
--   public.can_run_payout()          live md5 89df9c8374026f5cf0fda7a3222867fc
--   public._has_functional_role()    live md5 4285d2d96bb143ce8206fd46422a12a9
--   public.normalize_role()          live md5 0814f50865b7ddc49f75285706001e9c (live has CRLF line endings; reproduced)
-- NOT real: auth.uid() (reads test.uid), the user_profile / functional_assignment tables (only the columns the functions read),
--   facility (id only, for the FK), set_updated_at, and public.rent_slice_probe() below.
-- rent_slice_probe(): a SECURITY INVOKER stand-in for the `rent` CTE of public.get_reserve_targets(), copied from its live body (read 2026-12-02):
--   `select max(coalesce(fl.total_monthly_rent, fl.monthly_rent)) from facility_lease fl where coalesce(fl.status,'active') <> 'inactive'`.
--   It is NOT the real function (that one reads a dozen other tables); it only shows what an INVOKER caller sees through the new policies.
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;
create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;

create table public.user_profile (id uuid primary key, email text, is_active boolean default true, role text default 'user');
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles jsonb);

-- normalize_role: live text has CRLF line endings; build it with them so the md5 matches live
do $$ begin
  execute 'create or replace function public.normalize_role(p text) returns text language sql immutable as $function$'
    || replace(E'\n  select case p\n    when ''care_home_admin''    then ''home_admin''\n    when ''care_home_director'' then ''home_director''\n    when ''care_home_staff''    then ''caregiver''\n    else p end;\n', E'\n', E'\r\n')
    || '$function$';
end $$;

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
-- live: owner postgres, EXECUTE held by authenticated / service_role (normalize_role is also executable by anon / PUBLIC, as live)
revoke all on function public.can_run_payout(), public._has_functional_role(text[]) from public, anon;
grant execute on function public.can_run_payout(), public._has_functional_role(text[]) to authenticated, service_role;
grant execute on function public.normalize_role(text) to anon, authenticated, service_role;

create table public.facility (id uuid primary key);
create or replace function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;

create table public.facility_lease (
  id uuid not null default gen_random_uuid(),
  facility_id uuid not null,
  landlord_name text,
  landlord_phone text,
  landlord_email text,
  landlord_address text,
  is_related_party boolean not null default false,
  monthly_rent numeric(12,2),
  rent_effective_year integer,
  payment_method text,
  payment_due_day smallint,
  lease_start_date date,
  lease_end_date date,
  deposit_amount numeric(12,2),
  status text not null default 'active',
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  total_monthly_rent numeric(12,2),
  is_split_payment boolean not null default false,
  autopay boolean not null default false,
  payment_portal_url text,
  portal_login_email text,
  portal_login_notes text,
  paying_bank_label text,
  bank_memo text,
  constraint facility_lease_pkey primary key (id),
  constraint facility_lease_facility_id_fkey foreign key (facility_id) references public.facility(id) on delete cascade,
  constraint facility_lease_payment_method_check check (payment_method = any (array['ach','check','zelle','wire','auto_debit','other'])),
  constraint facility_lease_status_check check (status = any (array['active','ended','pending'])));
create index idx_flease_facility on public.facility_lease using btree (facility_id);
create unique index uq_flease_one_active on public.facility_lease using btree (facility_id) where (status = 'active');
create trigger trg_facility_lease_updated_at before update on public.facility_lease for each row execute function public.set_updated_at();
alter table public.facility_lease enable row level security;
create policy facility_lease_authenticated_all on public.facility_lease as permissive for all to authenticated using (true) with check (true);
revoke all on public.facility_lease from public, anon;
grant select, insert, update, delete on public.facility_lease to authenticated;
grant all on public.facility_lease to service_role;
grant select, insert, update, delete on public.facility, public.user_profile, public.functional_assignment to authenticated;

-- three homes, three leases (each home may hold one ACTIVE lease). Rents are distinct so a read is recognisable.
insert into public.facility(id) values
  ('00000000-0000-0000-0000-00000000f001'), ('00000000-0000-0000-0000-00000000f002'), ('00000000-0000-0000-0000-00000000f003');
insert into public.facility_lease(id, facility_id, landlord_name, monthly_rent, total_monthly_rent, status, portal_login_email) values
  ('00000000-0000-0000-0000-00000000fa01', '00000000-0000-0000-0000-00000000f001', 'Landlord One',   1000.00, 1000.00, 'active', 'one@landlord.test'),
  ('00000000-0000-0000-0000-00000000fa02', '00000000-0000-0000-0000-00000000f002', 'Landlord Two',   2000.00, 2500.00, 'active', 'two@landlord.test'),
  ('00000000-0000-0000-0000-00000000fa03', '00000000-0000-0000-0000-00000000f003', 'Landlord Three', 3000.00, null,    'ended',  'three@landlord.test');

create or replace function public.rent_slice_probe() returns numeric language sql stable as
$$ select max(coalesce(fl.total_monthly_rent, fl.monthly_rent)) from public.facility_lease fl where coalesce(fl.status,'active') <> 'inactive' $$;
grant execute on function public.rent_slice_probe() to anon, authenticated, service_role;

-- Logins (n = the last two digits of the uuid).
--  1 app_manager  2 executive_director  3 office_manager                                       (the three WRITE seats)
--  4 accounting_manager  5 resident_services_coordinator                                       (READ-ONLY seats)
--  6 compliance_manager (Team Lead)  7 placement_agent  8 home_director  9 NO functional role   (nothing)
-- 10 INACTIVE office_manager   11 INACTIVE accounting_manager   12 INACTIVE resident_services_coordinator      (nothing: not active)
-- 13 caregiver whose additional_roles holds office_manager     (documented: can_run_payout() counts additional_roles -> read + write)
-- 14 home_director whose additional_roles holds accounting_manager  (nothing: the read-only seats are matched on the PRIMARY role only)
-- 15 platform admin, no functional role                         (nothing)
-- 16 caregiver whose additional_roles holds resident_services_coordinator (nothing, same reason as 14)
-- 17 office_manager whose user_profile.is_active is NULL          (nothing: NULL is not active)
-- 18 accounting_manager whose functional_assignment.user_email differs from user_profile.email only in CASE (nothing: the join is exact,
--    like _has_functional_role(); documented so a change shows up)
create or replace function pg_temp.mk_id(p_n int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-0000000000' || lpad(p_n::text, 2, '0'))::uuid $$;
create or replace function pg_temp.mk(p_n int, p_email text, p_role text, p_active boolean default true, p_platform text default 'user', p_addl jsonb default null) returns void language plpgsql as $$
declare v_id uuid := ('00000000-0000-0000-0000-0000000000' || lpad(p_n::text, 2, '0'))::uuid;
begin
  insert into public.user_profile(id, email, is_active, role) values (v_id, p_email, p_active, p_platform);
  if p_role is not null then insert into public.functional_assignment(user_email, assigned_role, additional_roles) values (p_email, p_role, p_addl); end if;
end $$;
select pg_temp.mk(1,  'appmgr@x.test',      'app_manager');
select pg_temp.mk(2,  'execdir@x.test',     'executive_director');
select pg_temp.mk(3,  'officemgr@x.test',   'office_manager');
select pg_temp.mk(4,  'acctmgr@x.test',     'accounting_manager');
select pg_temp.mk(5,  'rsc@x.test',         'resident_services_coordinator');
select pg_temp.mk(6,  'teamlead@x.test',    'compliance_manager');
select pg_temp.mk(7,  'placement@x.test',   'placement_agent');
select pg_temp.mk(8,  'homedir@x.test',     'home_director');
select pg_temp.mk(9,  'norole@x.test',      null, true, 'staff');
select pg_temp.mk(10, 'inactive-om@x.test', 'office_manager', false);
select pg_temp.mk(11, 'inactive-am@x.test', 'accounting_manager', false);
select pg_temp.mk(12, 'inactive-rsc@x.test','resident_services_coordinator', false);
select pg_temp.mk(13, 'cg-addl-om@x.test',  'caregiver', true, 'user', '["office_manager"]'::jsonb);
select pg_temp.mk(14, 'hd-addl-am@x.test',  'home_director', true, 'user', '["accounting_manager"]'::jsonb);
select pg_temp.mk(15, 'platadmin@x.test',   null, true, 'admin');
select pg_temp.mk(16, 'cg-addl-rsc@x.test', 'caregiver', true, 'user', '["resident_services_coordinator"]'::jsonb);
select pg_temp.mk(17, 'nullactive-om@x.test', 'office_manager', null);
insert into public.user_profile(id, email, is_active, role) values (pg_temp.mk_id(18), 'mixedcase-am@x.test', true, 'user');
insert into public.functional_assignment(user_email, assigned_role) values ('MixedCase-AM@x.test', 'accounting_manager');
