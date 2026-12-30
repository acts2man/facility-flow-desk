-- Stubs for a throwaway PostgreSQL: just what migration 20261231181500 reads. Made-up people only.
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;
create table public.user_profile (id uuid primary key, email text, first_name text, last_name text, display_name text, is_active boolean default true);
create table public.functional_assignment (user_email text, assigned_role text, additional_roles jsonb default '[]');
create function public.can_use_check_deposits() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                  where up.id = auth.uid() and up.is_active
                    and fa.assigned_role in ('accounting_manager','office_manager','executive_director','app_manager')) $$;
create function public.is_exec() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                  where up.id = auth.uid() and fa.assigned_role in ('executive_director','app_manager')) $$;
create function public.effective_actor_uuid(p uuid default null) returns uuid language sql stable as $$ select coalesce(p, auth.uid()) $$;
grant execute on function public.effective_actor_uuid(uuid) to authenticated;
create table public.lead (id uuid primary key, first_name text, last_name text, date_of_birth date, gender text,
  medi_cal_cin text, insurance_id text);
create table public.recup_track (id uuid primary key, lead_id uuid references public.lead(id), admission_date date, discharge_date date);
create table public.recup_authorization (id uuid primary key default gen_random_uuid(), track_id uuid references public.recup_track(id),
  status text, start_date date, end_date date, auth_number text);
create function public.is_recup_lead(p uuid) returns boolean language sql stable as $$ select p <> '10000000-0000-0000-0000-000000000004' $$;
create table public.accounting_invoice (id int); create table public.billing_profile (id int);

insert into public.user_profile (id, email, first_name) values
  ('00000000-0000-0000-0000-00000000000a', 'acct@test', 'Acct'), ('00000000-0000-0000-0000-00000000000b', 'exec@test', 'Exec'),
  ('00000000-0000-0000-0000-00000000000c', 'cg@test', 'Care'), ('00000000-0000-0000-0000-00000000000d', 'om@test', 'Office');
insert into public.functional_assignment values ('acct@test', 'accounting_manager', '[]'), ('exec@test', 'executive_director', '[]'),
  ('cg@test', 'caregiver', '[]'), ('om@test', 'office_manager', '[]');
