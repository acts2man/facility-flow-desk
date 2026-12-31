-- Local fixture for 20270103211700 (backfill tasks to Placement only) and 20270103211800 (RSC moved-out task).
-- Column shapes follow live (read 2026-12-31) for the columns these functions touch.
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
create function public.normalize_role(t text) returns text language sql immutable as $$ select lower(btrim(t)) $$;
create function public.add_work_days(d date, n int) returns date language sql immutable as $$ select d + n $$;
create table public.user_profile (id uuid primary key, email text, first_name text, last_name text, is_active boolean default true, exclude_from_task_assignment boolean default false);
create table public.functional_assignment (user_email text, assigned_role text, additional_roles jsonb default '[]');
create table public.facility (id uuid primary key, name text, facility_type text default 'main', home_number text);
create table public.room (id uuid primary key, facility_id uuid, status text default 'active', room_type text default 'private', room_number text);
create table public.bed (id uuid primary key, room_id uuid, status text, bed_label text);
create table public.resident (id uuid primary key, first_name text, last_name text, status text, discharge_date date, discharge_type text);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid, start_date date, created_at timestamptz default now());
create table public.system_alert (id uuid primary key default gen_random_uuid(), resident_id uuid, resolved_at timestamptz,
  alert_type text, alert_domain text, severity text, assigned_to_user_id text, title text, description text, action_url text,
  context_key text, source_entity_type text, source_entity_id text, triggered_by_action text, escalation_status text,
  facility_id uuid, promotable boolean not null default true, task_id uuid, resolved_by text);
create table public.task_event (task_id uuid, event text, from_status text, to_status text, actor_id uuid, detail text);
create table public.functional_dual_role (user_email text primary key, role text, note text);
create table public.backfill_plan (id uuid primary key, bed_id uuid, outgoing_resident_id uuid, expected_vacancy_date date,
  status text, notes text);
create table public.task (id uuid primary key default gen_random_uuid(), title text, description text, acceptance_criteria text,
  due_date date, priority text, source text, task_type text, assigned_to uuid, reviewer_id uuid, status text,
  source_entity_type text, source_entity_id uuid, department text, facility_id uuid, last_activity_at timestamptz,
  closed_at timestamptz, reviewed_at timestamptz, review_note text, reminder_stage text, last_reminder_at timestamptz,
  created_at timestamptz default now());
-- The Team Lead (tl@x) holds Resident Services in full as a dual role, like Julie on live.
insert into functional_dual_role values ('tl@x','resident_services_coordinator','dual');
