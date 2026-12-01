-- A throwaway model of just enough of the CRM to exercise row security on public.user_facility_access: the table in its CURRENT
-- live shape (one policy, authenticated_all, FOR ALL, true / true; authenticated holds INSERT/SELECT/UPDATE/DELETE, anon nothing,
-- read from live 2026-11-27), the facility table it points at, the two user tables the gate reads, the LIVE body of
-- can_administer_user_accounts() (read from live 2026-11-27, copied verbatim), and one login per seat.
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;   -- live: service_role and postgres carry BYPASSRLS; anon and authenticated do not
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
-- live: the API roles can use the auth schema (auth.uid() must be callable by them, or every policy that calls it would raise 42501 itself)
grant usage on schema auth to anon, authenticated, service_role;
create or replace function auth.uid() returns uuid language sql stable as
$$ select coalesce(nullif(current_setting('test.uid', true), ''), nullif(current_setting('request.jwt.claim.sub', true), ''))::uuid $$;

create table public.user_profile (id uuid primary key, email text, is_active boolean default true, role text);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles text[]);
grant usage on schema public to anon, authenticated, service_role;
grant select on public.user_profile, public.functional_assignment to authenticated;   -- the gate is SECURITY DEFINER, but the proof also reads them

-- live body, verbatim (SECURITY DEFINER, search_path pinned)
create or replace function public.can_administer_user_accounts()
 returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $function$
  select exists (
           select 1 from public.user_profile up
            where up.id = auth.uid() and up.is_active and up.role = 'admin')
      or exists (
           select 1 from public.user_profile up
             join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where up.id = auth.uid() and up.is_active
              and fa.assigned_role = any (array['app_manager']));  -- widen here, e.g. array['app_manager', 'office_manager']
$function$;
revoke all on function public.can_administer_user_accounts() from public, anon;
grant execute on function public.can_administer_user_accounts() to authenticated, service_role;

create table public.facility (id uuid primary key default gen_random_uuid(), name text);
insert into public.facility (id, name) values
  ('f0000000-0000-0000-0000-00000000000a', 'Home A'), ('f0000000-0000-0000-0000-00000000000b', 'Home B'), ('f0000000-0000-0000-0000-00000000000c', 'Home C');

create table public.user_facility_access (
  id uuid primary key default gen_random_uuid(),
  user_id uuid, user_email text,
  facility_id uuid references public.facility(id) on delete cascade,
  created_at timestamptz default now());
alter table public.user_facility_access enable row level security;
create policy authenticated_all on public.user_facility_access as permissive for all to authenticated using (true) with check (true);
grant insert, select, update, delete on public.user_facility_access to authenticated;
grant all on public.user_facility_access to service_role;
-- anon: nothing (live, after 20261126030851)

create or replace function pg_temp.mk(p_n int, p_email text, p_role text, p_active boolean default true, p_platform text default 'user') returns void language plpgsql as $$
declare v_id uuid := ('00000000-0000-0000-0000-0000000000' || lpad(p_n::text, 2, '0'))::uuid;
begin
  insert into auth.users(id) values (v_id);
  insert into public.user_profile(id, email, is_active, role) values (v_id, p_email, p_active, p_platform);
  if p_role is not null then insert into public.functional_assignment(user_email, assigned_role) values (p_email, p_role); end if;
end $$;
select pg_temp.mk(1,  'exec@x.test',       'executive_director');                       -- platform role 'user' here
select pg_temp.mk(2,  'appmgr@x.test',     'app_manager');
select pg_temp.mk(3,  'officemgr@x.test',  'office_manager');
select pg_temp.mk(4,  'compliance@x.test', 'compliance_manager');
select pg_temp.mk(5,  'acct@x.test',       'accounting_manager');
select pg_temp.mk(6,  'rsc@x.test',        'resident_services_coordinator');
select pg_temp.mk(7,  'placement@x.test',  'placement_agent');
select pg_temp.mk(8,  'homedir@x.test',    'home_director');
select pg_temp.mk(9,  'homeadm@x.test',    'home_admin');
select pg_temp.mk(10, 'caregiver@x.test',  'caregiver');
select pg_temp.mk(11, 'it@x.test',         'it_department');
select pg_temp.mk(12, 'inactive-appmgr@x.test', 'app_manager', false);
select pg_temp.mk(13, 'platformadmin@x.test', null, true, 'admin');                      -- platform admin, NO functional role
select pg_temp.mk(14, 'norole@x.test',     null);
select pg_temp.mk(15, 'exec-admin@x.test', 'executive_director', true, 'admin');         -- like live's executive_director (platform admin)
select pg_temp.mk(16, 'care-staff@x.test', 'care_home_staff');                          -- legacy names stay home-limited seats
select pg_temp.mk(17, 'care-admin@x.test', 'care_home_admin');

-- rows as they would stand on live: the caregiver and the home admin each belong to ONE home; the home director to two.
insert into public.user_facility_access (id, user_id, user_email, facility_id) values
  ('a0000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000010', 'caregiver@x.test', 'f0000000-0000-0000-0000-00000000000a'),
  ('a0000000-0000-0000-0000-000000000009', '00000000-0000-0000-0000-000000000009', 'homeadm@x.test',   'f0000000-0000-0000-0000-00000000000a'),
  ('a0000000-0000-0000-0000-000000000081', '00000000-0000-0000-0000-000000000008', 'homedir@x.test',   'f0000000-0000-0000-0000-00000000000a'),
  ('a0000000-0000-0000-0000-000000000082', '00000000-0000-0000-0000-000000000008', 'homedir@x.test',   'f0000000-0000-0000-0000-00000000000b');
-- the two legacy-named home-limited seats also belong to one home each, so every limited seat has an OWN row to attack
insert into public.user_facility_access (id, user_id, user_email, facility_id) values
  ('a0000000-0000-0000-0000-000000000016', '00000000-0000-0000-0000-000000000016', 'care-staff@x.test', 'f0000000-0000-0000-0000-00000000000b'),
  ('a0000000-0000-0000-0000-000000000017', '00000000-0000-0000-0000-000000000017', 'care-admin@x.test', 'f0000000-0000-0000-0000-00000000000c');
