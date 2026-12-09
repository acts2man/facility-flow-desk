-- Fixture for 20261209161500_maintenance_proof_photos (throwaway cluster only; never run against live).
-- Shapes read from live (read-only, 2026-12-09). The functions under test and the ones they depend on are cut out of the REAL migrations by
-- scripts/verify-maintenance-proof-sql.sh. Stand-ins: normalize_role, storage.objects + storage.foldername (Supabase's own), the live
-- task_sync_completed_flag Rule 1 + completed flag, resident_document / overseer_can_access_resident (only reached by other buckets).
-- Names are made up, emails are example.com.
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated, anon, service_role;
grant execute on function auth.uid() to authenticated, anon, service_role;
grant usage on schema public to authenticated, anon, service_role;

create or replace function public.normalize_role(p text) returns text language sql immutable as $$
  select case p when 'care_home_admin' then 'home_admin' when 'care_home_director' then 'home_director' when 'care_home_staff' then 'caregiver' else p end $$;

create table public.user_profile (id uuid primary key, email text not null, first_name text, last_name text, role text,
  is_active boolean default true, created_at timestamptz default now());
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text not null, assigned_role text,
  created_at timestamptz default now());
create table public.facility (id uuid primary key default gen_random_uuid(), name text, home_number text);

create table public.task (
  id uuid primary key default gen_random_uuid(), task_type text, due_date date not null default current_date,
  completed_flag boolean default false, completed_datetime timestamptz, status text default 'pending',
  created_at timestamptz default now(), updated_at timestamptz default now(), title text not null, description text,
  acceptance_criteria text not null default 'done', assigned_to uuid references public.user_profile(id), assigned_by uuid,
  reviewer_id uuid, priority text default 'normal', source text default 'manual', rework_count integer default 0,
  submitted_at timestamptz, first_submitted_at timestamptz, reviewed_at timestamptz, closed_at timestamptz, last_activity_at timestamptz,
  review_note text, facility_id uuid references public.facility(id), source_entity_id text,
  constraint task_status_check check (status in ('pending','submitted','approved','rework','cancelled')));
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid not null references public.task(id) on delete cascade,
  event text, from_status text, to_status text, actor_id uuid, detail text, created_at timestamptz default now());
create table public.task_comment (id uuid primary key default gen_random_uuid(), task_id uuid not null references public.task(id) on delete cascade,
  author_id uuid, body text, kind text default 'comment' check (kind in ('comment','question','reply')), created_at timestamptz default now());
create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text,
  assigned_role text, notify_roles text[], assigned_to_user_id text, facility_id uuid, triggered_at timestamptz, context_key text,
  title text, description text, action_url text, source_entity_type text, source_entity_id text, triggered_by_action text,
  escalation_status text, promotable boolean, resolved_at timestamptz);
create unique index system_alert_ctx on public.system_alert (context_key) where resolved_at is null;

create table public.walkthrough (id uuid primary key default gen_random_uuid(), overseer_id uuid, status text default 'draft', is_practice boolean default false);
create table public.walkthrough_item (id uuid primary key default gen_random_uuid(), category text, label text);
create table public.walkthrough_answer (id uuid primary key default gen_random_uuid(), walkthrough_id uuid references public.walkthrough(id),
  item_id uuid references public.walkthrough_item(id), task_id uuid references public.task(id), note text, urgent boolean default false);
create table public.overseer_repair_state (task_id uuid primary key references public.task(id) on delete cascade, answer_id uuid not null,
  on_it_at timestamptz, on_it_by uuid, escalated_at timestamptz, closed_note text, closed_photo_path text);
create table public.maintenance_group_member (user_id uuid primary key references public.user_profile(id), is_primary boolean not null default false,
  active boolean not null default true);
create table public.overseer_portal_settings (key text primary key, value text not null, updated_at timestamptz default now(), updated_by uuid);
create table public.task_type_setting (task_type text primary key, photo_on_close text default 'optional');
create table public.resident_document (resident_id uuid, document_type text, file_url text);
create function public.overseer_can_access_resident(p text) returns boolean language sql stable as $$ select false $$;

-- live task_sync_completed_flag (Rule 1 + completed flag; other rules omitted: not reachable by a walkthrough task)
create or replace function public.task_sync_completed_flag() returns trigger language plpgsql as $$
begin
  if new.status = 'submitted' and new.reviewer_id is not null and new.reviewer_id = new.assigned_to then
    new.status := 'approved'; new.submitted_at := coalesce(new.submitted_at, now()); new.first_submitted_at := coalesce(new.first_submitted_at, now());
    new.reviewed_at := now(); new.closed_at := coalesce(new.closed_at, now());
  end if;
  new.completed_flag := (new.status = 'approved');
  new.updated_at := now();
  return new;
end $$;
create trigger trg_task_sync_completed_flag before insert or update on public.task for each row execute function public.task_sync_completed_flag();

-- Supabase storage (stand-in with the real column names used here)
create schema if not exists storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text);
create or replace function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated, anon, service_role;
grant select, insert, update, delete on storage.objects to authenticated;
-- owner / owner_id are set by Supabase storage from the JWT; a trigger stands in for that
create function storage.stamp_owner() returns trigger language plpgsql as $$ begin new.owner := auth.uid(); new.owner_id := auth.uid()::text; return new; end $$;
create trigger stamp_owner before insert on storage.objects for each row execute function storage.stamp_owner();

grant select, insert, update on public.task to authenticated;   -- the live task policies are open to parties; the guards are what is tested
create policy task_all on public.task for all to authenticated using (true) with check (true);
alter table public.task enable row level security;
grant select, insert on public.task_event, public.task_comment to authenticated;
