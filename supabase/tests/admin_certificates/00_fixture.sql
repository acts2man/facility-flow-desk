-- MODEL of the existing live objects the Administrator Certificates migration touches, for a THROWAWAY PostgreSQL cluster only.
-- Not a copy of live: just enough shape (types, keys, the open facility policy, Supabase's default privileges, auth.uid()) to run the proof.
create schema if not exists auth;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(current_setting('request.jwt.claim.sub', true), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')), '')::uuid $$;
grant execute on function auth.uid() to anon, authenticated, service_role;
-- Supabase's default privileges: every new table / function in public is handed to anon, authenticated, service_role.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

create table public.user_profile (id uuid primary key, email text not null, is_active boolean default true, role text default 'user');
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text not null, assigned_role text, additional_roles jsonb default '[]');
create table public.staff (id uuid primary key default gen_random_uuid(), first_name text not null, last_name text not null);
create table public.facility (id uuid primary key default gen_random_uuid(), name text not null, administrator_name text, administrator_contact text, home_number text, status text not null default 'active', facility_type text not null default 'main');
create table public.facility_association (id uuid primary key default gen_random_uuid(), facility_id uuid not null references public.facility(id), staff_id uuid references public.staff(id), person_name text, association_role text not null, pin_code text, certificate_expiration_date date, created_at timestamptz not null default now());
alter table public.facility enable row level security;
create policy authenticated_all on public.facility for all to authenticated using (true) with check (true);

create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end; $$;
create function public.effective_actor_uuid(p_uid uuid default null) returns uuid language sql stable set search_path = public as $$ select p_uid $$;
-- copied verbatim from live (2026-12-12): the existing five-seat gate the new one is compared against
create function public.is_facility_licensing_access() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid() and up.is_active and fa.assigned_role in ('executive_director','app_manager','home_director','compliance_manager','office_manager')); $$;

insert into public.facility(name, home_number) values ('Home A','1'), ('Home B','2'), ('Home C','3');
insert into public.staff(first_name, last_name) values ('Test','Staff1'), ('Test','Staff2');
insert into public.facility_association(facility_id, association_role) select id, 'administrator' from public.facility limit 1;
-- one active login per role (synthetic ids and emails)
insert into public.user_profile(id, email) select gen_random_uuid(), r || '@example.test' from unnest(array['executive_director','app_manager','home_director','compliance_manager','office_manager','accounting_manager','home_admin','placement_agent','resident_services_coordinator','home_overseer','caregiver']) r;
insert into public.functional_assignment(user_email, assigned_role) select r || '@example.test', r from unnest(array['executive_director','app_manager','home_director','compliance_manager','office_manager','accounting_manager','home_admin','placement_agent','resident_services_coordinator','home_overseer','caregiver']) r;
insert into public.user_profile(id, email) values (gen_random_uuid(), 'norole@example.test');
-- an INACTIVE office manager and a login holding a five-seat role only as an additional role: neither may pass
insert into public.user_profile(id, email, is_active) values (gen_random_uuid(), 'inactive_om@example.test', false);
insert into public.functional_assignment(user_email, assigned_role) values ('inactive_om@example.test', 'office_manager');
insert into public.user_profile(id, email) values (gen_random_uuid(), 'extra_role@example.test');
insert into public.functional_assignment(user_email, assigned_role, additional_roles) values ('extra_role@example.test', 'accounting_manager', '["office_manager"]');
