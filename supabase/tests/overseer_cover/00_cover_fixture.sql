-- Overseer cover proof, LOCAL ONLY (throwaway cluster, never run on live). Stands in for two live things the migration reads.
-- is_exec(): the live body, read 2026-12-12 (an active platform admin). user_coverage: the live shape (migration 20260826120001).
create or replace function public.is_exec() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_profile up where up.id = auth.uid() and up.is_active and up.role = 'admin') $$;
grant execute on function public.is_exec() to authenticated, service_role;

create table public.user_coverage (
  id uuid primary key default gen_random_uuid(),
  covered_user_id uuid not null references public.user_profile(id),
  covering_user_id uuid not null references public.user_profile(id),
  starts_on date not null, ends_on date, note text,
  created_by uuid references public.user_profile(id), created_at timestamptz default now(),
  constraint user_coverage_window_check check (ends_on is null or ends_on >= starts_on),
  constraint user_coverage_not_self_check check (covering_user_id <> covered_user_id));
alter table public.user_coverage enable row level security;
create policy user_coverage_authenticated_read on public.user_coverage for select to authenticated using (true);
grant select on public.user_coverage to authenticated; grant all on public.user_coverage to service_role;

-- The tables overseer_portal_my_access() reads (shapes from the overseer portal migration), and a name for each home.
alter table public.facility add column if not exists name text;
update public.facility set name = '#' || home_number || ' Home ' || home_number;
create table public.maintenance_group_member (user_id uuid, active boolean, is_primary boolean);
create table public.overseer_portal_settings (key text primary key, value text);
create table public.overseer_practice_access (user_id uuid);
