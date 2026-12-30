-- Minimal stand-ins for the live objects the migration uses. Roles and gates are driven by session settings.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
create table public.resident (id uuid primary key, status text default 'active');
create table public.facility (id uuid primary key, home_number text);
create table public.room (id uuid primary key, facility_id uuid, room_level text);
create table public.bed (id uuid primary key, room_id uuid);
create table public.assignment (id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid, status text, start_date date);
create table public.health_flag (id uuid primary key default gen_random_uuid(), name text not null, color text default 'gray');
create table public.resident_health_flag (id uuid primary key default gen_random_uuid(), resident_id uuid, health_flag_id uuid, health_flag_name text);
create table public.task (id uuid primary key default gen_random_uuid(), title text, description text, acceptance_criteria text, due_date date not null,
  priority text, source text, task_type text, assigned_to uuid, assigned_by uuid, reviewer_id uuid, status text, resident_id uuid, facility_id uuid,
  source_entity_type text, source_entity_id uuid, last_activity_at timestamptz, review_note text, reviewed_at timestamptz, closed_at timestamptz);
create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text, assigned_role text,
  notify_roles text[], context_key text, title text, description text, action_url text, source_entity_type text, source_entity_id text,
  promotable boolean not null default true, triggered_at timestamptz, triggered_by_action text, resolved_at timestamptz);
create unique index on public.system_alert (context_key) where resolved_at is null;
create table public.lead (id uuid primary key, status text);
create table public.pre_assessment (id uuid primary key default gen_random_uuid(), resident_id uuid, flag_bedridden boolean, flag_hospice boolean, flag_wound_care boolean);
create table public.in_person_assessment (id uuid primary key default gen_random_uuid(), resident_id uuid, ambulatory_status text, wounds_present boolean, hospice_enrolled boolean);
insert into public.health_flag (name) values ('HOSPICE'), ('DEMENTIA'), ('bedridden');
create or replace function public.medication_access_level() returns text language sql stable as $$ select nullif(current_setting('t.level', true), '') $$;
create or replace function public.medication__primary_role() returns text language sql stable as $$ select nullif(current_setting('t.role', true), '') $$;
create or replace function public.normalize_role(text) returns text language sql immutable as $$ select $1 $$;
create or replace function public.overseer_lock_applies() returns boolean language sql stable as $$ select current_setting('t.role', true) = 'home_overseer' $$;
create or replace function public.overseer_can_access_resident(text) returns boolean language sql stable as $$ select current_setting('t.home_ok', true) = 'yes' $$;
create or replace function public.medication__resident_home_ok(uuid) returns boolean language sql stable as $$ select current_setting('t.home_ok', true) = 'yes' $$;
create or replace function public.effective_actor_uuid(uuid) returns uuid language sql stable as $$ select $1 $$;
create or replace function public.appointment_task_home(p uuid) returns uuid language sql stable as $$
  select rm.facility_id from public.assignment a join public.bed b on b.id=a.bed_id join public.room rm on rm.id=b.room_id where a.resident_id=p and a.status='active' limit 1 $$;
create or replace function public.appointment_task_overseer(p uuid) returns uuid language sql stable as $$
  select case when p = '00000000-0000-0000-0000-0000000000f1' then '00000000-0000-0000-0000-0000000000a1'::uuid end $$;
create or replace function public.weekly_insurance_rsc_assignee() returns table(user_id uuid, email text, is_fallback boolean) language sql stable as $$
  select '00000000-0000-0000-0000-0000000000a2'::uuid, 'rsc@x', false $$;
-- Two homes: f1 has an overseer, f2 does not.
insert into public.facility values ('00000000-0000-0000-0000-0000000000f1','13'), ('00000000-0000-0000-0000-0000000000f2','14');
insert into public.room values ('00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000f1','ambulatory'), ('00000000-0000-0000-0000-0000000000c2','00000000-0000-0000-0000-0000000000f2','bedridden');
insert into public.bed values ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000c1'), ('00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000c2');
insert into public.resident (id) values ('00000000-0000-0000-0000-000000000001'), ('00000000-0000-0000-0000-000000000002');
insert into public.assignment (resident_id, bed_id, status) values ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000b1','active'),
  ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000000b2','active');
insert into public.lead values ('00000000-0000-0000-0000-0000000000d1','decision'), ('00000000-0000-0000-0000-0000000000d2','placed');
