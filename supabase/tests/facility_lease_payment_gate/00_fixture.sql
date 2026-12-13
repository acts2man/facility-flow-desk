-- Throwaway model of public.facility_lease_payment exactly as live stands BEFORE 20261212191600 (read from live 2026-12-01, read-only selects):
--   15 columns with their live types/defaults/NOT NULLs, PK, FK to facility_lease ON DELETE CASCADE, idx_flp_lease, the BEFORE UPDATE
--   set_updated_at trigger (stub body: the real one just stamps updated_at), RLS on, ONE policy authenticated_all (FOR ALL, true/true),
--   grants authenticated=arwd, service_role=arwdDxtm, anon/PUBLIC none.
-- REAL, copied from live (md5(prosrc) is asserted equal to the live value in 01_proof.sql, so "real" is checked, not claimed):
--   public.can_run_payout()          live md5 89df9c8374026f5cf0fda7a3222867fc
--   public._has_functional_role()    live md5 4285d2d96bb143ce8206fd46422a12a9
--   public.normalize_role()          live md5 0814f50865b7ddc49f75285706001e9c (live has CRLF line endings; reproduced)
-- NOT real: auth.uid() (reads test.uid), the user_profile / functional_assignment tables (only the columns the two functions read),
--   facility_lease (id only, for the FK) and set_updated_at.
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
-- live: the function owner is postgres and EXECUTE is held by authenticated / service_role (anon is not asserted here)
grant execute on function public.can_run_payout(), public._has_functional_role(text[]), public.normalize_role(text) to authenticated, service_role, anon;

create table public.facility_lease (id uuid primary key);
create or replace function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;

create table public.facility_lease_payment (
  id uuid not null default gen_random_uuid(),
  lease_id uuid not null,
  installment_number integer not null default 1,
  installment_label text,
  amount numeric(12,2) not null,
  due_day smallint,
  due_day_label text,
  autopay boolean not null default true,
  bank_memo text,
  paying_bank_label text,
  split_reason text,
  active boolean not null default true,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint facility_lease_payment_pkey primary key (id),
  constraint facility_lease_payment_lease_id_fkey foreign key (lease_id) references public.facility_lease(id) on delete cascade);
create index idx_flp_lease on public.facility_lease_payment using btree (lease_id);
create trigger trg_facility_lease_payment_updated_at before update on public.facility_lease_payment for each row execute function public.set_updated_at();
alter table public.facility_lease_payment enable row level security;
create policy facility_lease_payment_authenticated_all on public.facility_lease_payment as permissive for all to authenticated using (true) with check (true);
revoke all on public.facility_lease_payment from public, anon;
grant select, insert, update, delete on public.facility_lease_payment to authenticated;
grant all on public.facility_lease_payment to service_role;
grant select, insert, update, delete on public.facility_lease, public.user_profile, public.functional_assignment to authenticated;

insert into public.facility_lease(id) values ('00000000-0000-0000-0000-00000000fa01');
insert into public.facility_lease_payment(lease_id, installment_number, amount, bank_memo) values
  ('00000000-0000-0000-0000-00000000fa01', 1, 1000.00, 'seed 1'),
  ('00000000-0000-0000-0000-00000000fa01', 2, 2000.00, 'seed 2'),
  ('00000000-0000-0000-0000-00000000fa01', 3, 3000.00, 'seed 3');

-- Logins. 1-7 are the seven seats under test; 8-10 are edge cases of can_run_payout() itself.
--  1 app_manager  2 executive_director  3 office_manager                  (the three payout seats)
--  4 accounting_manager  5 compliance_manager (Team Lead)  6 placement_agent  7 caregiver     (everyone else)
--  8 caregiver whose additional_roles holds office_manager   9 INACTIVE office_manager   10 platform admin, no functional role
-- 11 office_manager whose is_active is NULL (counts as not active)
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
select pg_temp.mk(5,  'teamlead@x.test',    'compliance_manager');
select pg_temp.mk(6,  'placement@x.test',   'placement_agent');
select pg_temp.mk(7,  'caregiver@x.test',   'caregiver');
select pg_temp.mk(8,  'cg-addl@x.test',     'caregiver', true, 'user', '["office_manager"]'::jsonb);
select pg_temp.mk(9,  'inactive-om@x.test', 'office_manager', false);
select pg_temp.mk(10, 'platadmin@x.test',   null, true, 'admin');
select pg_temp.mk(11, 'nullactive-om@x.test', 'office_manager', null);
