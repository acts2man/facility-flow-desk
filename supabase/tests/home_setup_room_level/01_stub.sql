-- Local PG16 stubs for the home setup migrations (no live database touched).
-- Run: bash supabase/tests/home_setup_room_mobility/run_local.sh
do $$ begin
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant usage on schema auth to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;
create table public.facility (id uuid primary key);
create table public.user_profile (id uuid primary key);
create table public.room (id uuid primary key, facility_id uuid, room_number text, capacity int, room_type text, status text);
-- Stub scope rule: only home 'aaaaaaaa-...' is allowed.
create or replace function public.maintenance_review_scope_ok(p uuid) returns boolean language sql stable as
  $$ select p = 'aaaaaaaa-0000-0000-0000-000000000001'::uuid $$;
create or replace function public.effective_actor_uuid(p uuid default null) returns uuid language sql stable as $$ select p $$;
grant execute on function public.maintenance_review_scope_ok(uuid), public.effective_actor_uuid(uuid) to authenticated;
insert into public.facility values ('aaaaaaaa-0000-0000-0000-000000000001'),('bbbbbbbb-0000-0000-0000-000000000002');
insert into public.room values
  ('00000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','1',1,'private','active'),
  ('00000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','2',2,'shared_male','active'),
  ('00000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','3',1,'private','active'),
  ('00000000-0000-0000-0000-000000000009','bbbbbbbb-0000-0000-0000-000000000002','9',1,'private','active');
create table public.facility_fire_extinguisher_service (facility_id uuid, expiration_date date);
