-- Throwaway-Postgres fixture: the SHAPE of live (columns read from information_schema on 2026-12-07, no rows copied),
-- plus the live bodies of the helpers the report calls, copied verbatim from pg_get_functiondef. Used only by
-- scripts/verify-overseer-accountability-sql.sh. Nothing here touches live.

do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(coalesce(current_setting('request.jwt.claims', true), '{}')::json ->> 'sub', '')::uuid $$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
-- Supabase hands every new function in public to anon, authenticated and service_role by default; so does the fixture,
-- which is what makes the migration's own revoke lines testable.
alter default privileges for role postgres in schema public grant execute on functions to anon, authenticated, service_role;

create table public.facility (
  id uuid not null default gen_random_uuid() primary key, name text not null, address text, phone text, capacity integer,
  care_home_license_number text, administrator_name text, administrator_contact text, llc_id text not null, billing_entity_id uuid,
  home_number text, status text not null default 'active', created_at timestamptz default now(), updated_at timestamptz default now(),
  legacy_base44_id text, image_url text, facility_type text not null default 'main', break_count smallint not null default 2,
  display_name text, licensee_staff_id uuid, licensee_admin_id uuid, licensee_name text);

create table public.functional_assignment (
  id uuid not null default gen_random_uuid() primary key, user_email text not null, assigned_role text,
  additional_roles jsonb default '[]'::jsonb, care_home_id text default '', created_at timestamptz default now(), updated_at timestamptz default now());

create table public.holidays (holiday_date date not null primary key, name text not null, created_at timestamptz not null default now(), created_by uuid);

create table public.overseer_rule (key text not null primary key, value jsonb not null, note text,
  updated_at timestamptz not null default now(), updated_by uuid);

create table public.user_profile (
  id uuid not null primary key, email text not null, first_name text, last_name text, role text default 'staff', profile_photo_url text,
  is_active boolean default true, created_at timestamptz default now(), updated_at timestamptz default now(), is_admin boolean default false,
  display_name text, departments jsonb default '[]'::jsonb, department text, inbox_email text, tab_access jsonb default '[]'::jsonb,
  approval_status text default 'approved', approved_by text, approved_at timestamptz, denial_reason text, ssn_pin_hash text,
  ssn_pin_attempts integer default 0, ssn_pin_locked_until timestamptz, email_signature text, mfa_required boolean not null default true,
  theme text, exclude_from_task_assignment boolean not null default false);

create table public.task (
  id uuid not null default gen_random_uuid() primary key, legacy_base44_id text, care_home_id text, task_type text, client_name text,
  due_date date not null, completed_flag boolean default false, status text default 'pending', completed_datetime timestamptz,
  completed_by text, attachments jsonb default '[]'::jsonb, created_at timestamptz default now(), updated_at timestamptz default now(),
  title text not null, description text, acceptance_criteria text not null, assigned_to uuid, assigned_by uuid, reviewer_id uuid,
  priority text default 'normal', source text default 'manual', rework_count integer default 0, submitted_at timestamptz,
  reviewed_at timestamptz, review_note text, escalated_at timestamptz, resident_id uuid, facility_id uuid, reminder_stage text,
  last_reminder_at timestamptz, escalated_to uuid, first_submitted_at timestamptz, closed_at timestamptz, last_activity_at timestamptz,
  source_entity_type text, source_entity_id uuid, timecard_id uuid, approval_amount numeric, approval_category text, approved_by uuid,
  approval_recurrence text, requested_approver_id uuid, snoozed_until date, error_what_wrong text, error_what_affected text,
  error_corrected boolean not null default false, error_closed_by uuid, acknowledged_at timestamptz, acknowledged_by uuid,
  department text, verification_outcome text, verification_note text, verification_period text, error_made_by uuid,
  error_made_by_confirmed_by uuid, error_made_by_confirmed_at timestamptz, question_pending_since timestamptz,
  error_review_outcome text, error_review_decided_by uuid, error_review_decided_at timestamptz, error_type text,
  error_correction_task_id uuid,
  constraint task_status_ck check (status in ('pending','submitted','approved','rework','cancelled')));

-- walkthrough and walkthrough_visit: live columns + the constraints that matter to the report (copied from the Slice 1 / visit migrations)
create table public.walkthrough (
  id uuid not null default gen_random_uuid() primary key, facility_id uuid references public.facility(id), is_practice boolean not null default false,
  overseer_id uuid not null references public.user_profile(id), client_key uuid not null, walkthrough_date date not null, week_start date not null,
  status text not null default 'draft' check (status in ('draft','submitted','cancelled')), arrival_at timestamptz, arrival_photo_path text,
  departure_at timestamptz, departure_photo_path text, submitted_at timestamptz, created_at timestamptz not null default now(),
  constraint walkthrough_practice_ck check ((is_practice and facility_id is null) or (not is_practice and facility_id is not null)),
  constraint walkthrough_client_key_uk unique (overseer_id, client_key));

create table public.walkthrough_visit (
  id uuid not null default gen_random_uuid() primary key, walkthrough_id uuid not null unique references public.walkthrough(id) on delete cascade,
  overseer_id uuid not null, facility_id uuid not null references public.facility(id), arrival_at timestamptz not null, arrival_photo_path text,
  departure_at timestamptz, departure_photo_path text, home_count integer not null check (home_count >= 1), allowed_minutes numeric not null,
  grace_minutes numeric not null check (grace_minutes >= 0), enforce boolean not null, elapsed_microseconds bigint, actual_minutes numeric,
  over boolean, reason_code text, reason_text text, late_checkout boolean not null default false, minutes_reliable boolean not null default true,
  arrival_skipped boolean not null default false, arrival_skip_reason text, departure_skipped boolean not null default false,
  departure_skip_reason text, arrival_location_result text, arrival_lat numeric, arrival_lng numeric, arrival_accuracy_m numeric,
  arrival_location_at timestamptz, departure_location_result text, departure_lat numeric, departure_lng numeric, departure_accuracy_m numeric,
  departure_location_at timestamptz, created_at timestamptz not null default now(),
  constraint walkthrough_visit_reason_code_ck check (reason_code is null or reason_code in ('licensing_visit','resident_emergency_awol','staff_shortage','other','forgot_to_check_out')),
  constraint walkthrough_visit_arrival_skip_ck check ((arrival_skipped and arrival_skip_reason is not null) or (not arrival_skipped and arrival_skip_reason is null)),
  constraint walkthrough_visit_departure_skip_ck check ((departure_skipped and departure_skip_reason is not null) or (not departure_skipped and departure_skip_reason is null)));

-- as on live: the walkthrough tables and the rule table grant nothing to clients, so only definer functions can read them
alter table public.walkthrough enable row level security;
alter table public.walkthrough_visit enable row level security;
alter table public.overseer_rule enable row level security;
revoke all on public.walkthrough, public.walkthrough_visit, public.overseer_rule from public, anon, authenticated;

-- live view, pg_get_viewdef 2026-12-07 (security_invoker)
create view public.v_task_metrics with (security_invoker = true) as
 SELECT id AS task_id, title, assigned_to AS assignee, reviewer_id AS reviewer, assigned_by, priority, status, due_date, created_at,
    first_submitted_at, closed_at, last_activity_at, COALESCE(rework_count, 0) AS rework_count,
    CASE WHEN first_submitted_at IS NOT NULL THEN round(EXTRACT(epoch FROM first_submitted_at - created_at) / 86400.0)::integer ELSE NULL::integer END AS days_to_first_submit,
    CASE WHEN closed_at IS NOT NULL THEN round(EXTRACT(epoch FROM closed_at - created_at) / 86400.0)::integer ELSE NULL::integer END AS days_to_close,
    CASE WHEN due_date IS NULL THEN 0
         WHEN closed_at IS NOT NULL THEN GREATEST(0, (closed_at AT TIME ZONE 'America/Los_Angeles'::text)::date - due_date)
         ELSE GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - due_date) END AS days_late,
    CASE WHEN last_activity_at IS NOT NULL THEN GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - (last_activity_at AT TIME ZONE 'America/Los_Angeles'::text)::date) ELSE NULL::integer END AS days_since_activity,
    (status = ANY (ARRAY['pending'::text, 'rework'::text])) AND due_date IS NOT NULL AND due_date < (now() AT TIME ZONE 'America/Los_Angeles'::text)::date AS is_overdue,
    task_type, error_corrected,
    to_char((created_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text) AS created_month,
    CASE WHEN closed_at IS NOT NULL THEN to_char((closed_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text) ELSE NULL::text END AS closed_month
   FROM task t;
grant select on public.v_task_metrics to authenticated;

-- live helper bodies, verbatim
CREATE OR REPLACE FUNCTION public.normalize_role(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $function$
  select case p when 'care_home_admin' then 'home_admin' when 'care_home_director' then 'home_director' when 'care_home_staff' then 'caregiver' else p end;
$function$;
CREATE OR REPLACE FUNCTION public.overseer__week_start(d date) RETURNS date LANGUAGE sql IMMUTABLE AS $function$ select d - (extract(isodow from d)::int - 1) $function$;
CREATE OR REPLACE FUNCTION public.overseer__rule(p_key text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
declare v jsonb;
begin
  select r.value into v from public.overseer_rule r where r.key = p_key;
  if v is null then raise exception 'overseer_rule % is missing', p_key using errcode = '22023'; end if;
  return v;
end $function$;
CREATE OR REPLACE FUNCTION public.is_work_day(p_date date) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
  select extract(isodow from p_date) < 6 and not exists (select 1 from public.holidays h where h.holiday_date = p_date);
$function$;
CREATE OR REPLACE FUNCTION public.next_work_day_on_or_after(p_date date) RETURNS date LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
declare d date := p_date;
begin
  while not public.is_work_day(d) loop d := d + 1; end loop;
  return d;
end;
$function$;
CREATE OR REPLACE FUNCTION public.prev_work_day_on_or_before(p_date date) RETURNS date LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
declare d date := p_date;
begin
  while not public.is_work_day(d) loop d := d - 1; end loop;
  return d;
end;
$function$;
CREATE OR REPLACE FUNCTION public.walkthrough_visit__enforce() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  select coalesce((select r.value #>> '{}' from public.overseer_rule r where r.key = 'page_open.visit_guide') = 'true', false)
$function$;

-- live rule values (read 2026-12-07). The proof moves walkthrough_late_start_week and the visit switch itself, inside a rolled-back batch.
insert into public.overseer_rule (key, value, note, updated_at) values
  ('rhythm.walkthrough', '{"late1": 1, "late2": 2, "weekday": 1, "holiday_shift": "next"}', 'Weekly rhythm: walkthrough.', now() - interval '30 days'),
  ('walkthrough_late_start_week', '"2026-12-07"', 'First week a missed walkthrough counts as late.', now() - interval '30 days'),
  ('page_open.visit_guide', '"false"', 'Page switch: the guided visit.', now() - interval '3 days');
