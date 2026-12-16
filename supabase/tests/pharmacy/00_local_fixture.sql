-- Throwaway-cluster fixture for the pharmacy proof. Mimics only what the migration and proof touch: the three Supabase
-- roles (with Supabase's default "grant everything" privileges, which is exactly what the migration must undo), auth.uid(),
-- user_profile, functional_assignment, resident (open authenticated_all policy, like live) and set_updated_at().
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub', '')::uuid
$$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

-- Supabase's defaults: every new table in public is fully open to anon / authenticated / service_role.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

create table public.user_profile (id uuid primary key, email text, role text, is_active boolean not null default true);
create table public.functional_assignment (user_email text, assigned_role text);
create table public.resident (
  id uuid primary key default gen_random_uuid(), first_name text, status text, updated_at timestamptz default now()
);
create table public.medication (id uuid primary key default gen_random_uuid(), resident_id uuid, medication_name text);
alter table public.resident enable row level security;
create policy authenticated_all on public.resident for all to authenticated using (true) with check (true);

create function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

insert into public.user_profile (id, email, role, is_active) values
  ('00000000-0000-0000-0000-000000000001', 'director@x.test',    'user',  true),
  ('00000000-0000-0000-0000-000000000002', 'exec@x.test',        'user',  true),
  ('00000000-0000-0000-0000-000000000003', 'caregiver@x.test',   'user',  true),
  ('00000000-0000-0000-0000-000000000004', 'accounting@x.test',  'user',  true),
  ('00000000-0000-0000-0000-000000000005', 'overseer@x.test',    'user',  true),
  ('00000000-0000-0000-0000-000000000006', 'admin@x.test',       'admin', true),
  ('00000000-0000-0000-0000-000000000007', 'inactive@x.test',    'user',  false),
  ('00000000-0000-0000-0000-000000000008', 'nofa@x.test',        'user',  true),
  ('00000000-0000-0000-0000-000000000009', 'adminrole@x.test',   'admin', true);
insert into public.functional_assignment (user_email, assigned_role) values
  ('director@x.test',   'home_director'),
  ('exec@x.test',       'executive_director'),
  ('caregiver@x.test',  'caregiver'),
  ('accounting@x.test', 'accounting_manager'),
  ('overseer@x.test',   'home_overseer'),
  ('inactive@x.test',   'home_director'),
  ('adminrole@x.test',  'caregiver');            -- platform admin WITH a functional role: the role decides, not "admin"
insert into public.resident (first_name, status) values ('Test', 'active'), ('Test2', 'active');
insert into public.medication (resident_id, medication_name) select id, 'Med' from public.resident limit 1;
