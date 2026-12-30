-- Stand-ins for the live objects My Profile part 2 reads (calendar, holidays, caregiver notices, trainings).
-- Throwaway cluster only (scripts/verify-my-profile-sql.sh).
create table if not exists public.fx_role (user_id uuid primary key, role text);
create or replace function public.overseer__role_of(p_uid uuid) returns text language sql stable as
  $$ select role from public.fx_role where user_id = p_uid $$;
create or replace function public.calendar__is_seat(p_uid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.overseer__role_of(p_uid) in ('home_overseer', 'placement_agent', 'office_manager', 'accounting_manager',
                                                       'resident_services_coordinator', 'executive_director', 'app_manager',
                                                       'home_director', 'compliance_manager'), false)
$$;
create or replace function public.calendar__is_exec(p_uid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.overseer__role_of(p_uid) in ('executive_director', 'app_manager'), false)
$$;
create table public.calendar_block (id uuid primary key default gen_random_uuid(), user_id uuid not null,
  starts_on date not null, ends_on date not null, reason text not null, note text, created_by uuid,
  created_at timestamptz default now(), updated_at timestamptz default now(), cancelled_at timestamptz);
create table public.holidays (holiday_date date primary key, name text not null);
create table public.time_off (id uuid primary key default gen_random_uuid(), staff_id uuid references public.staff(id),
  starts_on date not null, ends_on date, scope text, reason text, note text, status text default 'requested',
  requested_at timestamptz, requested_via text, created_by uuid);
create table public.training_module (module_key text primary key, kind text, title text);
create table public.staff_training_entry (id uuid primary key default gen_random_uuid(), staff_id uuid, kind text,
  module_key text, entry_date date, hours numeric, voided_at timestamptz, created_at timestamptz default now());
