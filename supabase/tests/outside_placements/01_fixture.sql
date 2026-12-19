-- Minimal stand-in for the live objects 20261219170500_outside_placements.sql reads. Local throwaway cluster only.
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema storage;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public, storage to anon, authenticated, service_role;
grant execute on function auth.uid() to public;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (bucket_id text, name text, owner uuid, owner_id text);
alter table storage.objects enable row level security;
create table public.user_profile (id uuid primary key, email text, is_active boolean, exclude_from_task_assignment boolean,
  created_at timestamptz default now(), display_name text, first_name text, last_name text, role text);
create table public.functional_assignment (user_email text, assigned_role text, additional_roles jsonb default '[]');
create function public.normalize_role(text) returns text language sql immutable as $$ select lower(btrim($1)) $$;
create function public.effective_actor_uuid(p uuid default null) returns uuid language sql stable as $$ select p $$;
create table public.llc (llc_id text primary key, name text, principal_address text, remit_to_name text,
  remit_to_address text, remit_instructions text, phone text, email text, stripe_connect_account_id text);
insert into public.llc values ('LLC-0014', 'Sacramento Senior Placement LLC', '7000 Franklin Blvd', 'Sacramento Senior Placement LLC',
  '7000 Franklin Blvd, Suite 140', 'Please include the invoice number on your check.', null, null, null);
create table public.task (id uuid primary key default gen_random_uuid(), title text, description text, acceptance_criteria text,
  due_date date, priority text, source text, task_type text, assigned_to uuid, assigned_by uuid, reviewer_id uuid,
  status text, source_entity_type text, source_entity_id uuid, department text, last_activity_at timestamptz,
  closed_at timestamptz, reviewed_at timestamptz, review_note text, updated_at timestamptz,
  -- the live CHECKs on task (read from supabase/migrations + db-baseline)
  constraint task_status_check check (status in ('pending', 'submitted', 'approved', 'rework', 'cancelled')),
  constraint task_priority_check check (priority in ('low', 'normal', 'high')),
  constraint task_source_check check (source in ('manual', 'auto', 'timecard_reject', 'system_alert')),
  constraint task_department_check check (department is null or department in ('resident_services', 'accounting', 'office')));
create table public.task_event (id bigserial primary key, task_id uuid, event text, from_status text, to_status text,
  actor_id uuid, detail text);
-- people
insert into public.user_profile (id, email, is_active, created_at, display_name) values
 ('00000000-0000-0000-0000-00000000000a', 'acct@x', true, now() - interval '2 years', 'Accountant'),
 ('00000000-0000-0000-0000-00000000000b', 'place@x', true, now(), 'Placement Agent'),
 ('00000000-0000-0000-0000-00000000000c', 'care@x', true, now(), 'Caregiver'),
 ('00000000-0000-0000-0000-00000000000d', 'backup@x', true, now(), 'RSC backup'),
 ('00000000-0000-0000-0000-00000000000e', 'gone@x', false, now(), 'Inactive accountant');
insert into public.functional_assignment values
 ('acct@x', 'accounting_manager', '[]'), ('place@x', 'placement_agent', '[]'), ('care@x', 'caregiver', '[]'),
 ('backup@x', 'resident_services_coordinator', '["placement_agent"]'), ('gone@x', 'accounting_manager', '[]');
