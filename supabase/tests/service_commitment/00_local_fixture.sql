-- Minimal local stand-ins so the record-only migration can be applied to a
-- throwaway cluster. These reproduce only what the migration references; they
-- are NOT a model of production and are never applied to live.
create extension if not exists pgcrypto;

do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if;
end $$;

create schema if not exists auth;
-- auth.uid() stand-in driven by a session setting.
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('test.uid', true), '')::uuid;
$$;

create or replace function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end; $$;

-- All three legacy pairs live maps, not just one.
create or replace function public.normalize_role(p text) returns text language sql immutable as $$
  select case p
           when 'care_home_admin'    then 'home_admin'
           when 'care_home_director' then 'home_director'
           when 'care_home_staff'    then 'caregiver'
           else p
         end;
$$;

create table if not exists public.user_profile (
  id uuid primary key, email text, first_name text, last_name text,
  is_active boolean not null default true, role text
);
create table if not exists public.functional_assignment (
  user_email text primary key, assigned_role text, additional_roles jsonb
);
create table if not exists public.staff (id uuid primary key default gen_random_uuid(), full_name text);

-- admin_personnel WITHOUT the three service-commitment columns: the migration
-- must add them. Only the columns the migration or the function touches.
create table if not exists public.admin_personnel (
  id uuid primary key default gen_random_uuid(),
  full_legal_name text not null,
  relationship_type text,
  staff_id uuid references public.staff(id),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.is_exec() returns boolean
 language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from user_profile up
                 where up.id = auth.uid() and up.is_active and up.role = 'admin');
$$;

create or replace function public._has_functional_role(p_roles text[]) returns boolean
 language sql stable security definer as $$
  select exists (
    select 1 from user_profile up
      join functional_assignment fa on fa.user_email = up.email
     where up.id = auth.uid()
       and ( normalize_role(fa.assigned_role) = any(p_roles)
          or exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
                      where normalize_role(ar) = any(p_roles)) ) );
$$;

create or replace function public.can_run_payout() returns boolean
 language sql stable security definer set search_path to 'public' as $$
  SELECT public._has_functional_role(ARRAY['app_manager','executive_director','office_manager']); $$;

grant usage on schema public to anon, authenticated, service_role;
