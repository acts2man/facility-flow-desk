-- Minimal stand-ins for the live objects the migration touches (local PG16 only, never live).
do $$ begin if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if; end $$;
create schema if not exists auth;
create table public.user_profile (id uuid primary key, email text, is_active boolean);
create table public.functional_assignment (user_email text, assigned_role text);
create table public.overseer_practice_access (user_id uuid primary key references public.user_profile(id), added_by uuid, added_at timestamptz not null default now());
create table public.walkthrough (id uuid primary key, overseer_id uuid, facility_id uuid, is_practice boolean, arrival_at timestamptz, arrival_photo_path text);
create table public.walkthrough_visit (walkthrough_id uuid primary key, overseer_id uuid, facility_id uuid, arrival_at timestamptz, arrival_photo_path text,
  home_count integer not null check (home_count >= 1), allowed_minutes numeric not null, grace_minutes numeric, enforce boolean, arrival_skipped boolean, arrival_skip_reason text);
create table public.stub_homes (n int);
create function public.overseer__my_homes() returns setof uuid language sql as $$ select gen_random_uuid() from generate_series(1, (select n from public.stub_homes)) $$;
create function public.effective_actor_uuid(u uuid) returns uuid language sql as $$ select u $$;
create function public.walkthrough_visit__grace() returns numeric language sql as $$ select 5::numeric $$;
create function public.walkthrough_visit__enforce() returns boolean language sql as $$ select true $$;
create function public.walkthrough_visit__owned(p uuid) returns public.walkthrough language sql as $$ select * from public.walkthrough where id = p $$;
create function public.walkthrough_visit__json(v public.walkthrough_visit) returns jsonb language sql as $$ select to_jsonb(v) $$;
insert into public.user_profile values
  ('00000000-0000-0000-0000-000000000001','a@x',true),('00000000-0000-0000-0000-000000000002','b@x',true),
  ('00000000-0000-0000-0000-000000000003','c@x',false),('00000000-0000-0000-0000-000000000004','d@x',true);
insert into public.functional_assignment values ('A@x','home_overseer'),('b@x','home_overseer'),('c@x','home_overseer'),('d@x','caregiver');
insert into public.overseer_practice_access values ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000aa', '2026-12-01');
