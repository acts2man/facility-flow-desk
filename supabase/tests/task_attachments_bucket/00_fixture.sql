-- A throwaway model of just enough of the CRM + Supabase Storage to exercise row security on storage.objects (local PostgreSQL only; nothing
-- here touches the live database). REAL files are loaded, not re-typed: the task-visibility migration (public.can_see_task), the overseer
-- lock function (overseer_lock_applies) and the overseer storage-lock migration (the CURRENT live overseer_can_add/read_object). Modelled
-- from live (read 2026-12-11): storage.objects (RLS on, authenticated has select/insert/update/delete), the permissive policy app_buckets_all
-- (bucket in a fixed list), and public.task_select as the live four-way CASE. Variables (psql -v): lockmig, taskmig, storagemig.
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

create table public.user_profile (id uuid primary key, email text, is_active boolean default true, role text, is_admin boolean default false);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles jsonb default '[]'::jsonb, created_at timestamptz default now());
create table public.user_coverage (covering_user_id uuid, covered_user_id uuid, starts_on date, ends_on date);
grant select on public.user_profile, public.functional_assignment, public.user_coverage to authenticated;
create or replace function public.normalize_role(p text) returns text language sql immutable as
$$ select case p when 'care_home_admin' then 'home_admin' when 'care_home_director' then 'home_director' when 'care_home_staff' then 'caregiver' else p end $$;

-- the task tables, then the REAL can_see_task migration (it also creates the old task policies), then the live task_select CASE
create table public.task (
  id uuid primary key default gen_random_uuid(), title text, task_type text,
  assigned_to uuid, assigned_by uuid, reviewer_id uuid, requested_approver_id uuid, escalated_to uuid,
  attachments jsonb default '[]'::jsonb);
create table public.task_comment (id uuid primary key default gen_random_uuid(), task_id uuid references public.task(id), body text, attachments jsonb default '[]'::jsonb);
create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid);
alter table public.task enable row level security; alter table public.task_comment enable row level security; alter table public.task_event enable row level security;
grant select, insert, update, delete on public.task, public.task_comment, public.task_event to authenticated;
\i :taskmig
-- live (2026-12-11): is_legal_exec = primary role executive_director / app_manager. Modelled by the same two role names.
create function public.is_legal_exec() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                   where up.id = auth.uid() and up.is_active and fa.assigned_role in ('executive_director','app_manager')) $$;
create function public.is_exec_projects_access() returns boolean language sql stable as $$ select public.is_legal_exec() $$;
create function public.is_licensing_access() returns boolean language sql stable as $$ select public.is_legal_exec() $$;
drop policy task_select on public.task;
create policy task_select on public.task for select to authenticated using (
  case when task_type = 'legal_case' then public.is_legal_exec()
       when task_type = 'permit_item' then public.is_exec_projects_access()
       when task_type = 'licensing_item' then public.is_licensing_access()
       else public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to) end);

-- the REAL overseer lock function
\i :lockmig

-- resident objects the REAL storage-lock migration refers to (its bodies are validated at creation). Overseer access to a resident is a
-- stub that says no: the resident-documents answer is then identical before and after, which is exactly what the proof compares.
create table public.resident_document (id uuid primary key default gen_random_uuid(), resident_id uuid, document_type text, file_url text);
create function public.overseer_can_access_resident(p text) returns boolean language sql stable as $$ select false $$;

-- Storage model
create schema storage;
grant usage on schema storage to anon, authenticated, service_role;
create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid, owner_id text, created_at timestamptz default now(), unique (bucket_id, name));
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to authenticated;
grant all on storage.objects, storage.buckets to service_role;
insert into storage.buckets (id, name, public) values
  ('care-home-files','care-home-files',true), ('resident-documents','resident-documents',false), ('discharge-paperwork','discharge-paperwork',true),
  ('resident-photos','resident-photos',true), ('walkthrough-photos','walkthrough-photos',false), ('facility-documents','facility-documents',false);
-- live app_buckets_all (read 2026-12-11)
create policy app_buckets_all on storage.objects as permissive for all to authenticated
  using (bucket_id = any (array['resident-documents','care-home-files','discharge-paperwork','care-home-activity','resident-photos','resident-consent','facility-images','facility-documents','ivr-audio','call-recordings']))
  with check (bucket_id = any (array['resident-documents','care-home-files','discharge-paperwork','care-home-activity','resident-photos','resident-consent','facility-images','facility-documents','ivr-audio','call-recordings']));
-- live walkthrough_photos policies are not what is under test: model them as permissive-true so the lock's `true` branch is observable
create policy walkthrough_photos_insert on storage.objects as permissive for insert to authenticated with check (bucket_id = 'walkthrough-photos');
create policy walkthrough_photos_select on storage.objects as permissive for select to authenticated using (bucket_id = 'walkthrough-photos');

-- the REAL overseer storage-lock migration (creates the restrictive overseer_files_lock_* policies)
\i :storagemig

-- scoreboard + a helper that runs a statement as the current role and reports 'ok' / sqlstate / row count
create table public.proof (seq serial, phase text, name text, ok boolean, detail text);
grant insert, select on public.proof to authenticated, service_role, anon;
grant usage on sequence public.proof_seq_seq to authenticated, service_role, anon;
create function public.attempt(p_sql text) returns text language plpgsql as $$
declare n bigint;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return 'ok:' || n;
exception when others then return 'err:' || sqlstate;
end $$;
grant execute on function public.attempt(text) to authenticated, service_role, anon;
create function public.chk(p_phase text, p_name text, p_ok boolean, p_detail text default '') returns void language sql as
$$ insert into public.proof(phase, name, ok, detail) values (p_phase, p_name, coalesce(p_ok, false), p_detail) $$;
grant execute on function public.chk(text, text, boolean, text) to authenticated, service_role, anon;

-- logins
create function pg_temp.mk(p_n int, p_email text, p_roles text[], p_active boolean default true) returns void language plpgsql as $$
declare v_id uuid := ('00000000-0000-0000-0000-0000000000' || lpad(p_n::text, 2, '0'))::uuid; r text;
begin
  insert into auth.users(id) values (v_id);
  insert into public.user_profile(id, email, is_active, role) values (v_id, p_email, p_active, 'user');
  foreach r in array coalesce(p_roles, '{}') loop insert into public.functional_assignment(user_email, assigned_role) values (p_email, r); end loop;
end $$;
select pg_temp.mk(1,  'ed@x.test',        array['executive_director']);
select pg_temp.mk(2,  'hd@x.test',        array['home_director']);
select pg_temp.mk(3,  'cg@x.test',        array['caregiver']);          -- caregiver who is the ASSIGNEE of the normal task
select pg_temp.mk(4,  'other@x.test',     array['caregiver']);          -- unrelated caregiver
select pg_temp.mk(5,  'rsc@x.test',       array['resident_services_coordinator']);
select pg_temp.mk(21, 'ov@x.test',        array['home_overseer']);      -- the overseer: holds ONLY the home_overseer role
select pg_temp.mk(22, 'ov2@x.test',       array['home_overseer']);      -- a second overseer (not on the tasks)
-- tasks: T1 normal, assigned to the caregiver (03), assigned_by the overseer (21) so SHE can see it; T2 normal, only the caregiver 03 + the rsc 05 see it
-- (the home director and executive director see everything normal through can_see_task); T3 a legal case (executive_director / app_manager only).
insert into public.task (id, title, task_type, assigned_to, assigned_by) values
  ('a0000000-0000-0000-0000-000000000001', 'T1 visible to the overseer', null, '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000021'),
  ('a0000000-0000-0000-0000-000000000002', 'T2 hidden from the overseer', null, '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000005'),
  ('a0000000-0000-0000-0000-000000000003', 'T3 legal case', 'legal_case', null, null);

-- seed objects in the OLD buckets (inserted as the superuser, so no policy applies) for the select / update / delete probes
insert into storage.objects (bucket_id, name) select id, 'seed/a.pdf' from storage.buckets;

-- probe helpers: run a statement as the CURRENT role, report 'ok:<rows>' or 'err:<sqlstate>', and ALWAYS undo it (so probes never pile up)
create function public.probe(p_sql text) returns text language plpgsql as $$
declare n bigint;
begin
  begin
    execute p_sql; get diagnostics n = row_count;
    raise exception 'undo' using errcode = 'P0001';
  exception when sqlstate 'P0001' then return 'ok:' || n;
            when others then return 'err:' || sqlstate;
  end;
end $$;
-- attack(): run one statement as the CURRENT role (the "trick"), then count rows with a second statement, then ALWAYS undo both.
-- Returns the count as text, or 'err:<sqlstate>' when the trick itself was refused. The proof asserts the count is exactly '0', so a trick
-- that is refused outright (the attack never happened) reads as a failed check, not a pass.
create function public.attack(p_trick text, p_count text) returns text language plpgsql as $$
declare n bigint;
begin
  begin
    execute p_trick; execute p_count into n;
    raise exception 'undo:%', n using errcode = 'P0001';
  exception when sqlstate 'P0001' then return substring(sqlerrm from 6);
            when others then return 'err:' || sqlstate;
  end;
end $$;
create function public.cnt(p_sql text) returns text language plpgsql as $$
declare n bigint;
begin execute p_sql into n; return n::text; exception when others then return 'err:' || sqlstate; end $$;
create function public.as_seat(p_uid text, p_role text) returns void language plpgsql as $$
begin perform set_config('test.uid', coalesce(p_uid, ''), true); execute format('set local role %I', p_role); end $$;
grant execute on function public.probe(text), public.cnt(text), public.attack(text, text), public.as_seat(text, text) to authenticated, service_role, anon;
create table public.snap (phase text, seat text, probe text, result text);
grant insert, select on public.snap to authenticated, service_role, anon;
