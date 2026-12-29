-- Minimal stand-in for the live objects 20261229153500_anthem_recup_track.sql reads. Local throwaway cluster only.
set timezone = 'America/Los_Angeles';
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema storage;
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub',
                  nullif(current_setting('request.jwt.claim.sub', true), ''))::uuid $$;
grant usage on schema auth, public, storage to anon, authenticated, service_role;
grant execute on function auth.uid() to public;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (bucket_id text, name text, owner uuid, owner_id text);
alter table storage.objects enable row level security;
create table public.user_profile (id uuid primary key, email text, is_active boolean, exclude_from_task_assignment boolean,
  created_at timestamptz default now(), display_name text, full_name text, first_name text, last_name text, role text);
create table public.functional_assignment (user_email text, assigned_role text, additional_roles jsonb default '[]');
create function public.normalize_role(text) returns text language sql immutable as $$ select lower(btrim($1)) $$;
create function public.effective_actor_uuid(p uuid default null) returns uuid language sql stable as $$ select p $$;
create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
-- weekdays only here (live also skips holidays)
create function public.add_work_days(d date, n int) returns date language plpgsql immutable as $$
declare r date := d; k int := 0; begin
  while k < n loop r := r + 1; if extract(isodow from r) < 6 then k := k + 1; end if; end loop; return r; end $$;
-- the five MasterCare Long-Term seats (live: primary role, plus the RSC backup arm)
create function public.can_use_mc_lt_track() returns boolean language sql stable as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                  where up.id = auth.uid() and up.is_active
                    and fa.assigned_role in ('placement_agent','resident_services_coordinator','executive_director','app_manager','office_manager')) $$;
create table public.payer_alias (id uuid primary key default gen_random_uuid(), alias text, canonical text unique, category text,
  active boolean, billing_type text, prepaid boolean, proration_allowed boolean, move_in_proration_allowed boolean,
  move_out_proration_allowed boolean, hold_adjustment_type text, invoice_schedule text, billing_period_direction text,
  billing_calculation_method text, manual_only boolean, automation_enabled boolean, rate_type text, default_rate numeric,
  payment_terms_days int, authorization_required boolean, collections_track text, notes text);
create table public.facility (id uuid primary key default gen_random_uuid(), name text, home_number text, facility_type text, status text);
insert into public.facility (name, home_number, facility_type, status) values ('Test Home', '1', 'main', 'active');
create table public.lead (id uuid primary key default gen_random_uuid(), first_name text, last_name text, status text,
  payer_alias_id uuid);
create table public.resident (id uuid primary key default gen_random_uuid(), first_name text);
create table public.task (id uuid primary key default gen_random_uuid(), title text, description text, acceptance_criteria text,
  due_date date, priority text, source text, task_type text, assigned_to uuid, assigned_by uuid, reviewer_id uuid,
  status text default 'pending', source_entity_type text, source_entity_id uuid, department text, last_activity_at timestamptz,
  closed_at timestamptz, reviewed_at timestamptz, review_note text, updated_at timestamptz,
  constraint task_status_check check (status in ('pending', 'submitted', 'approved', 'rework', 'cancelled')),
  constraint task_priority_check check (priority in ('low', 'normal', 'high')),
  constraint task_source_check check (source in ('manual', 'auto', 'timecard_reject', 'system_alert')),
  constraint task_department_check check (department is null or department in ('resident_services', 'accounting', 'office')));
create table public.task_event (id bigserial primary key, task_id uuid, event text, from_status text, to_status text,
  actor_id uuid, detail text);
insert into public.user_profile (id, email, is_active) values ('00000000-0000-0000-0000-00000000000a', 'rsc@x', true);
insert into public.functional_assignment values ('rsc@x', 'resident_services_coordinator', '[]');
