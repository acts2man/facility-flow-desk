-- A throwaway model of just enough of the CRM to exercise public.staff_directory: the live column types of `staff` (read 2026-11-28), the
-- live bodies of normalize_role() and has_finance_access() (read from live 2026-11-28), batch_c_seat() and the two existing staff seat tests
-- (from the committed migrations), and then the REAL prior migration 20261126031049 (passed as :prior), so the "before" state is the
-- committed one and not a re-typed copy. Extra psql variable: -v prior=<path to 20261126031049_rls_people_staff_pay.sql>
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
grant usage on schema auth to anon, authenticated, service_role;
create or replace function auth.uid() returns uuid language sql stable as
$$ select coalesce(nullif(current_setting('test.uid', true), ''), nullif(current_setting('request.jwt.claim.sub', true), ''))::uuid $$;
grant usage on schema public to anon, authenticated, service_role;

create table public.user_profile (id uuid primary key, email text, is_active boolean default true, role text default 'user',
  tab_access jsonb default '[]'::jsonb, department text, departments jsonb default '[]'::jsonb);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles jsonb default '[]'::jsonb);
create table public.finance_access_grant (id uuid primary key default gen_random_uuid(), user_id uuid, revoked_at timestamptz, starts_on date, expires_on date);

-- live body, verbatim (read 2026-11-28; IMMUTABLE, no search_path)
create or replace function public.normalize_role(p text) returns text language sql immutable as $f$
  select case p
    when 'care_home_admin'    then 'home_admin'
    when 'care_home_director' then 'home_director'
    when 'care_home_staff'    then 'caregiver'
    else p end;
$f$;

-- live body, verbatim (read 2026-11-28)
create or replace function public.has_finance_access() returns boolean language sql stable security definer set search_path to 'public' as $f$
  select exists (
    select 1 from user_profile up
    where up.id = auth.uid() and up.is_active
      and (up.role = 'admin'
           or up.department = 'accounting'
           or up.departments ? 'accounting')
  )
  or exists (
    select 1 from finance_access_grant g
    join user_profile up on up.id = g.user_id and up.is_active
    where g.user_id = auth.uid() and g.revoked_at is null
      and (now() at time zone 'America/Los_Angeles')::date between g.starts_on and g.expires_on
  );
$f$;

-- committed body (20261125211500), ACL as on live: postgres + service_role only
create or replace function public.batch_c_seat(p_roles text[], p_tokens text[]) returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (
             normalize_role(fa.assigned_role) = any (p_roles)
          or exists (select 1
                       from jsonb_array_elements_text(
                              case when jsonb_typeof(up.tab_access) = 'array' then up.tab_access else '[]'::jsonb end) tok
                      where tok = any (p_tokens))
          or (fa.assigned_role is null and up.role = 'admin')
       )
  );
$fn$;
revoke all on function public.batch_c_seat(text[], text[]) from public, anon, authenticated;
grant execute on function public.batch_c_seat(text[], text[]) to service_role;

-- live column types (read 2026-11-28)
create table public.staff (
  id uuid primary key default gen_random_uuid(),
  first_name text not null, last_name text not null, role text, assigned_facility_id uuid, status text not null default 'active',
  pay_rate numeric, pto_eligible boolean not null default false, tax_id_type text, tax_id_last4 text,
  contact_email text, contact_phone text, profile_image_url text, notes text, legacy_base44_id text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), payment_method text,
  aka_names text[] not null default '{}', needs_facility_assignment boolean not null default false, esign_consent_at timestamptz,
  do_not_rehire boolean not null default false, do_not_rehire_reason text, do_not_rehire_by uuid, do_not_rehire_at timestamptz,
  email_bounced_at timestamptz, email_bounce_reason text, email_bounce_detail text, email_bounce_count integer not null default 0,
  email_last_bounce_at timestamptz, email_delivery_delayed_at timestamptz);
create table public.staff_role_assignment (
  id uuid primary key default gen_random_uuid(), staff_id uuid references public.staff(id), facility_id uuid, staff_role text, is_primary boolean,
  status text default 'active', legacy_base44_id text, created_at timestamptz default now(), updated_at timestamptz default now(),
  pay_rate numeric, pay_rate_type text, pay_frequency text, pay_cycle_start_date date, pay_one_time_date date);
alter table public.staff enable row level security;
alter table public.staff_role_assignment enable row level security;
create policy authenticated_all on public.staff for all to authenticated using (true) with check (true);
create policy authenticated_all on public.staff_role_assignment for all to authenticated using (true) with check (true);
grant all on public.staff, public.staff_role_assignment to authenticated, anon, service_role;
-- the prior migration ALTERs this trigger function; a stub is enough here (the proof does not exercise scheduling)
create function public.block_schedule_for_do_not_rehire() returns trigger language plpgsql as $f$ begin return new; end $f$;
grant execute on function public.block_schedule_for_do_not_rehire() to public, anon;

-- the committed prior migration, exactly as merged
\i :prior

-- Two staff rows with EVERY field populated, so a blank can only come from the gate. A is flagged do-not-rehire.
insert into public.staff (id, first_name, last_name, role, status, tax_id_type, tax_id_last4, contact_email, notes, pay_rate, payment_method,
  do_not_rehire, do_not_rehire_reason, do_not_rehire_by, do_not_rehire_at,
  email_bounced_at, email_bounce_reason, email_bounce_detail, email_bounce_count, email_last_bounce_at, email_delivery_delayed_at)
values
 ('a0000000-0000-0000-0000-00000000000a','Ann','Flagged','caregiver','inactive','ssn','1234','a@x.test','secret note A', 20, 'ach',
   true,'left mid-shift','00000000-0000-0000-0000-0000000000aa', now(), now(),'hard_bounce','550 no such user', 3, now(), now()),
 ('a0000000-0000-0000-0000-00000000000b','Bob','Plain','caregiver','active','ein','5678','b@x.test','secret note B', 22, 'check',
   false,'reason B','00000000-0000-0000-0000-0000000000bb', now(), now(),'complaint','spam complaint', 1, now(), now());
