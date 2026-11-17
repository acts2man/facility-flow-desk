-- Throwaway-cluster fixture ONLY (scripts/verify-placement-payouts-sql.sh).
-- Minimal shapes of what 20261118031500_placement_payouts_phase_a.sql reads,
-- taken from live 2026-11-17. Never run this against live.
\set ON_ERROR_STOP on

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase default privileges: new public tables / functions reach these roles.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create table public.llc (llc_id text primary key, name text);
insert into public.llc values ('LLC-0009', 'Loving Legacy Senior Care LLC'), ('LLC-0014', 'Sacramento Senior Placement LLC');

create table public.facility (id uuid primary key default gen_random_uuid(), name text not null, home_number text,
  facility_type text, llc_id text not null, status text default 'active');
insert into public.facility (name, home_number, facility_type, llc_id) values
  ('#30 Main Home', '30', 'main', 'LLC-0009'),
  ('#90 Bed Lease Home', '90', 'bed_lease', 'LLC-0009'),
  ('#91 Room Board Home', '91', 'room_and_board', 'LLC-0009');
create table public.room (id uuid primary key default gen_random_uuid(), facility_id uuid not null references public.facility(id), room_number text not null);
create table public.bed (id uuid primary key default gen_random_uuid(), room_id uuid not null references public.room(id), bed_label text not null, status text default 'vacant');
create table public.resident (
  id uuid primary key default gen_random_uuid(), first_name text not null, last_name text not null,
  date_of_birth date, resident_match_key text, status text default 'active', move_in_date date,
  discharge_date date, discharge_type text, source_lead_id uuid, is_soft_deleted boolean default false,
  created_at timestamptz not null default now());
create table public.lead (
  id uuid primary key default gen_random_uuid(), first_name text not null, last_name text not null,
  status text default 'lead', source text, source_other text, using_agent boolean not null default false,
  agent_payment_type text, agent_payment_amount numeric(12,2), assigned_agent text, payer_not_known boolean default false,
  converted_resident_id uuid, created_at timestamptz not null default now(), updated_at timestamptz default now(),
  stage_entered_at timestamptz);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid not null, bed_id uuid not null,
  status text default 'active', start_date date not null, end_date date);
create table public.billing_profile (
  id uuid primary key default gen_random_uuid(), resident_id uuid not null, payer_name text not null, payer_type text,
  status text, billing_active boolean, is_soft_deleted boolean default false, rate_type text, rate_amount numeric,
  start_date date, end_date date, is_primary boolean default false, billing_setup_complete boolean);

create table public.user_profile (id uuid primary key, email text);
create table public.functional_assignment (user_email text, assigned_role text, additional_roles jsonb default '[]'::jsonb);
create or replace function public.normalize_role(r text) returns text language sql immutable as $$ select lower(btrim(r)) $$;
create or replace function public._has_functional_role(p_roles text[]) returns boolean language sql stable security definer as $$
  select exists (select 1 from user_profile up join functional_assignment fa on fa.user_email = up.email
   where up.id = auth.uid() and (normalize_role(fa.assigned_role) = any(p_roles)
     or exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar where normalize_role(ar) = any(p_roles))));
$$;
create or replace function public.can_run_payout() returns boolean language sql stable security definer set search_path to 'public' as $$
  select public._has_functional_role(array['app_manager','executive_director','office_manager']);
$$;
create or replace function public.effective_actor_uuid(p_uid uuid default null) returns uuid language sql stable set search_path to 'public' as $$
  select coalesce(p_uid, auth.uid())
$$;
create table public.audit_log (id uuid primary key default gen_random_uuid(), occurred_at timestamptz not null default now(),
  actor_id uuid, source text, event_category text, action text, entity_type text, entity_id text, resident_id text, field_changes jsonb);
create or replace function public.record_audit_event() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_changes jsonb;
begin
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(k, jsonb_build_object('old', to_jsonb(old) -> k, 'new', to_jsonb(new) -> k))
      into v_changes from jsonb_object_keys(to_jsonb(new)) k
     where (to_jsonb(old) -> k) is distinct from (to_jsonb(new) -> k) and k <> 'updated_at';
  end if;
  insert into public.audit_log (actor_id, source, event_category, action, entity_type, entity_id, resident_id, field_changes)
  values (auth.uid(), 'user', 'mutation', lower(tg_op), tg_table_name,
          coalesce(to_jsonb(new) ->> 'id', to_jsonb(old) ->> 'id'), coalesce(to_jsonb(new) ->> 'resident_id', to_jsonb(old) ->> 'resident_id'), v_changes);
  return null;
end $$;

-- Payment tables the feature must never write (shape irrelevant; they stay empty).
create table public.contractor_payment (id uuid primary key default gen_random_uuid());
create table public.check_register (id uuid primary key default gen_random_uuid());
create table public.vendor (id uuid primary key default gen_random_uuid());
create table public.intercompany_transfer (id uuid primary key default gen_random_uuid());
create table public.bank_transaction (id uuid primary key default gen_random_uuid());

insert into public.user_profile values
  ('00000000-0000-0000-0000-0000000000e1', 'exec@example.com'),
  ('00000000-0000-0000-0000-0000000000e2', 'office@example.com'),
  ('00000000-0000-0000-0000-0000000000a1', 'acct@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'home@example.com'),
  ('00000000-0000-0000-0000-0000000000a3', 'cg@example.com');
insert into public.functional_assignment (user_email, assigned_role) values
  ('exec@example.com', 'executive_director'), ('office@example.com', 'office_manager'),
  ('acct@example.com', 'accounting_manager'), ('home@example.com', 'home_director'), ('cg@example.com', 'caregiver');
