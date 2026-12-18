-- Minimal throwaway model: only the columns the two functions read. Not live data.
do $r$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if;
end $r$;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table public.user_profile (id uuid primary key, is_active boolean);
create table public.resident (id uuid primary key, is_soft_deleted boolean default false, income_setup_status text);
create table public.billing_profile (id uuid primary key default gen_random_uuid(), resident_id uuid, is_soft_deleted boolean, billing_active boolean,
  billing_contact_email text, billing_contact_name text, payer_name text, rate_exception boolean);
create table public.resident_autopay (resident_id uuid, status text, method_kind text);
create table public.resident_hold_event (id uuid primary key default gen_random_uuid(), resident_id uuid references public.resident(id) on delete cascade,
  status text, hold_start timestamptz default now());
create table public.billing_flag (id uuid primary key default gen_random_uuid(), name text, group_key text, derived_rule_key text, is_active boolean default true);
create table public.resident_billing_flag (id uuid primary key default gen_random_uuid(), resident_id uuid, billing_flag_id uuid,
  billing_flag_name text, group_key text, source text, created_by text, dismissed_at timestamptz);
create table public.overseer_ids (id uuid);
create function public.overseer_lock_applies() returns boolean language sql stable as $$ select exists (select 1 from public.overseer_ids where id = auth.uid()) $$;
create function public.can_write_billing_data() returns boolean language sql stable as $$ select not public.overseer_lock_applies() $$;
insert into public.billing_flag (name, group_key, derived_rule_key) values ('Out of Facility','status','out_of_facility');
insert into public.user_profile values ('00000000-0000-0000-0000-0000000000a1', true), ('00000000-0000-0000-0000-0000000000b2', true);
insert into public.overseer_ids values ('00000000-0000-0000-0000-0000000000b2');
insert into public.resident (id) values ('00000000-0000-0000-0000-000000000001'), ('00000000-0000-0000-0000-000000000002'), ('00000000-0000-0000-0000-000000000003');
-- Resident 3 already sits on an active hold with no flag (the state found on live).
insert into public.resident_hold_event (resident_id, status) values ('00000000-0000-0000-0000-000000000003', 'active');
grant usage on schema public, auth to authenticated;
grant select, insert, update, delete on public.resident_hold_event to authenticated;
