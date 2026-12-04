-- THROWAWAY-CLUSTER FIXTURE ONLY (never run on live). Minimal stand-ins for the live objects the Slice 1 migration and
-- the scorecard migration read: roles, login/role/home tables, holidays, the task tables, and the live helper functions.
do $$ begin
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
exception when duplicate_object then null; end $$;
create schema if not exists auth;
create table public.user_profile (id uuid primary key default gen_random_uuid(), email text, is_active boolean default true, role text,
  tab_access jsonb default '[]', created_at timestamptz default now());
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text,
  additional_roles text[], created_at timestamptz default now());
create table public.llc (id uuid primary key default gen_random_uuid());
create table public.facility (id uuid primary key default gen_random_uuid(), name text, home_number text, facility_type text, status text, llc_id uuid);
create table public.user_facility_access (id uuid primary key default gen_random_uuid(), user_id uuid, user_email text, facility_id uuid);
create table public.holidays (holiday_date date primary key, name text);
create table public.task (id uuid primary key default gen_random_uuid());
create table public.task_event (id uuid primary key default gen_random_uuid());
create table public.system_alert (id uuid primary key default gen_random_uuid());
grant usage on schema public to anon, authenticated, service_role;
create function public.normalize_role(r text) returns text language sql immutable as $$ select case r when 'care_home_director' then 'home_director' else r end $$;
create function public.effective_actor_uuid(u uuid default null) returns uuid language sql immutable as $$ select u $$;
create function public.is_role_admin() returns boolean language sql stable as $$ select false $$;
create function auth.uid() returns uuid language sql stable as $$ select (nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub')::uuid $$;
-- work-day helpers: the real ones are created by the recurring-tasks migration on main (SECURITY DEFINER, search_path public, pg_temp);
-- these local stand-ins have the same loop logic and a 2-row holidays table
create function public.is_work_day(p_date date) returns boolean language sql stable as
$$ select extract(isodow from p_date) < 6 and not exists (select 1 from public.holidays h where h.holiday_date = p_date) $$;
create function public.prev_work_day_on_or_before(p_date date) returns date language plpgsql stable as
$$ declare d date := p_date; begin while not public.is_work_day(d) loop d := d - 1; end loop; return d; end $$;
insert into public.holidays values ('2026-12-25', 'Christmas'), ('2027-01-01', 'New Year');
create schema if not exists storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
