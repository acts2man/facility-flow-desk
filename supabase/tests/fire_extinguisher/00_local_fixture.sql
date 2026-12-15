-- Fire extinguisher proof, LOCAL ONLY (throwaway cluster, never run on live).
-- The shapes of the live tables the migration reads, the roles Supabase has, and the live bodies of the helpers it calls
-- (overseer_lock_applies: 20261203155500; overseer__own_homes_of: 20261212191000; effective_actor_uuid: 20261109171449;
-- is_exec / normalize_role: as used by the other local proofs). The people and homes carry the same ids as on live.
create extension if not exists pgcrypto;
do $$ begin
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
exception when duplicate_object then null; end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

create schema if not exists cron;
create table cron.job (jobid serial primary key, jobname text unique, schedule text, command text, active boolean default true);
create or replace function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint language sql as $$
  insert into cron.job (jobname, schedule, command) values (p_name, p_schedule, p_command) returning jobid $$;

create table public.user_profile (id uuid primary key, email text, role text, is_active boolean,
  exclude_from_task_assignment boolean default false, created_at timestamptz default now());
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text);
create table public.facility (id uuid primary key, name text, home_number text, facility_type text, status text);
create table public.user_facility_access (id uuid primary key default gen_random_uuid(), user_id uuid, user_email text, facility_id uuid);
create table public.task (
  id uuid primary key default gen_random_uuid(), title text, description text, acceptance_criteria text, due_date date,
  priority text, source text, task_type text, assigned_to uuid, assigned_by uuid, reviewer_id uuid,
  status text default 'pending' check (status in ('pending','submitted','approved','rework','cancelled')),
  source_entity_type text, source_entity_id uuid, facility_id uuid, last_activity_at timestamptz,
  reviewed_at timestamptz, closed_at timestamptz, review_note text);
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid, event text, from_status text,
  to_status text, actor_id uuid, detail text, created_at timestamptz default now());
create table public.facility_document (id uuid primary key default gen_random_uuid(), facility_id uuid, entity_type text,
  constraint facility_document_entity_type_check check (entity_type = any (array['general','insurance_policy','lease',
    'license','utility_account','association','service_contract','maintenance','licensing_visit'])));

-- task is readable/writable by its parties on live (can_see_task); here every signed-in login, which is the WIDER case
alter table public.task enable row level security;
create policy task_all on public.task for all to authenticated using (true) with check (true);
grant select, insert, update on public.task, public.task_event to authenticated;
grant all on all tables in schema public to service_role;

create or replace function public.normalize_role(p text) returns text language sql immutable as $$
  select case lower(btrim(coalesce(p, ''))) when 'care_home_director' then 'home_director' else lower(btrim(coalesce(p, ''))) end $$;
grant execute on function public.normalize_role(text) to authenticated, service_role;
create or replace function public.is_exec() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_profile up where up.id = auth.uid() and up.is_active and up.role = 'admin') $$;
grant execute on function public.is_exec() to authenticated, service_role;
create or replace function public.overseer_lock_applies() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and public.normalize_role(fa.assigned_role) = 'home_overseer')
$$;
grant execute on function public.overseer_lock_applies() to authenticated, service_role;
create or replace function public.overseer__own_homes_of(p_user uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct f.id
  from public.user_profile cp
  join public.user_facility_access u
    on u.user_id = cp.id or lower(coalesce(u.user_email, '')) = lower(coalesce(cp.email, '~'))
  join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
  where cp.id = p_user
$$;
create or replace function public.effective_actor_uuid(p_uid uuid default null)
returns uuid language sql stable set search_path = public
as $fn$
  select case coalesce(p_uid, auth.uid())
           when '41e48971-5109-4b7f-b81c-02177f6cf06a'::uuid then '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'::uuid
           else coalesce(p_uid, auth.uid())
         end;
$fn$;
grant execute on function public.effective_actor_uuid(uuid) to authenticated, service_role;

insert into public.user_profile (id, email, role, is_active, created_at) values
  ('41e48971-5109-4b7f-b81c-02177f6cf06a', 'owner@test.local', 'admin', true, '2026-01-01'),
  ('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0', 'ed@test.local',    'admin', true, '2026-01-02'),
  ('00e331ef-95d2-4d7a-bed9-96900b569ccf', 'tl1@test.local',   'user',  true, '2026-01-03'),
  ('00e331ef-0000-4000-8000-000000000002', 'tl2@test.local',   'user',  true, '2026-01-04'),
  ('bfbe687a-0000-4000-8000-000000000001', 'ov@test.local',    'user',  true, '2026-01-05'),
  ('cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b', 'pa@test.local',    'user',  true, '2026-01-06'),
  ('4e2c7f9b-0000-4000-8000-000000000001', 'om@test.local',    'user',  true, '2026-01-07'),
  ('dead0000-0000-4000-8000-000000000001', 'oldtl@test.local', 'user',  false,'2026-01-08');
insert into public.functional_assignment (user_email, assigned_role) values
  ('owner@test.local','app_manager'), ('ed@test.local','executive_director'),
  ('tl1@test.local','compliance_manager'), ('tl2@test.local','compliance_manager'),
  ('ov@test.local','home_overseer'), ('pa@test.local','placement_agent'), ('om@test.local','office_manager'),
  ('oldtl@test.local','compliance_manager');
insert into public.facility (id, name, home_number, facility_type, status) values
  ('19cab6ac-b9bc-4880-9b58-ece28b0a1fe5', 'Home Twelve', '12', 'main', 'active'),
  ('007b37f7-b48d-4602-b690-d558a4fffca4', 'Home Ten',    '10', 'main', 'active'),
  ('383e4806-a2bf-4a24-8ec8-0742db9f2762', 'Home Four',   '4',  'main', 'active');
insert into public.user_facility_access (user_email, facility_id) values
  ('ov@test.local', '19cab6ac-b9bc-4880-9b58-ece28b0a1fe5'),
  ('ov@test.local', '383e4806-a2bf-4a24-8ec8-0742db9f2762');
