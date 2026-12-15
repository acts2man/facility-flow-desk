-- Throwaway-cluster ONLY (run_live_shape_check.sh). Makes the cluster look like live as far as 02_live_rolled_back_proof.sql can tell:
-- real user_profile / functional_assignment tables, one active login per role, a platform admin, role-less logins to borrow, and the
-- role helpers reading auth.uid() through those tables instead of the t.role stub in 00_fixture.sql. Never run on live.
create table public.user_profile (id uuid primary key, email text, role text, is_active boolean default true, created_at timestamptz default now());
create table public.functional_assignment (user_email text, assigned_role text);

create or replace function public.overseer__role() returns text language sql stable security definer set search_path = public as $$
  select fa.assigned_role from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email)
   where up.id = auth.uid() and coalesce(up.is_active, false) limit 1 $$;
create or replace function public.overseer__is_overseer() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.overseer__role() = 'home_overseer', false) $$;
create or replace function public.overseer__is_leadership() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.overseer__role() in ('executive_director', 'app_manager', 'home_director', 'compliance_manager'), false) $$;
create or replace function public.is_role_admin() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select up.role = 'admin' and coalesce(up.is_active, false) from public.user_profile up where up.id = auth.uid()), false)
      or coalesce(public.overseer__role() = 'app_manager', false) $$;

insert into public.user_profile (id, email, role, is_active, created_at) values
  ('00000000-0000-0000-0000-000000000101', 'home_overseer@proof.test',       'user',  true,  now() - interval '9 days'),
  ('00000000-0000-0000-0000-000000000102', 'compliance_manager@proof.test',  'user',  true,  now() - interval '8 days'),
  ('00000000-0000-0000-0000-000000000103', 'home_director@proof.test',       'user',  true,  now() - interval '7 days'),
  ('00000000-0000-0000-0000-000000000104', 'executive_director@proof.test',  'user',  true,  now() - interval '6 days'),
  ('00000000-0000-0000-0000-000000000105', 'accounting_manager@proof.test',  'user',  true,  now() - interval '5 days'),
  ('00000000-0000-0000-0000-000000000106', 'home_admin@proof.test',          'user',  true,  now() - interval '4 days'),
  ('00000000-0000-0000-0000-000000000107', 'app_manager@proof.test',         'user',  true,  now() - interval '3 days'),
  ('00000000-0000-0000-0000-000000000108', 'roleless1@proof.test',           'user',  true,  now() - interval '2 days'),
  ('00000000-0000-0000-0000-000000000109', 'roleless2@proof.test',           'user',  true,  now() - interval '1 days');
insert into public.functional_assignment (user_email, assigned_role) values
  ('home_overseer@proof.test', 'home_overseer'), ('compliance_manager@proof.test', 'compliance_manager'), ('home_director@proof.test', 'home_director'),
  ('executive_director@proof.test', 'executive_director'), ('accounting_manager@proof.test', 'accounting_manager'), ('home_admin@proof.test', 'home_admin'),
  ('app_manager@proof.test', 'app_manager');
