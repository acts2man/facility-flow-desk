-- Local PG16 stubs for the room-move proof (no live database touched).
do $$ begin
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant usage on schema auth to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;
create schema if not exists storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
create table public.facility (id uuid primary key);
create table public.user_profile (id uuid primary key, first_name text, last_name text, display_name text);
create table public.room (id uuid primary key, facility_id uuid, room_number text, capacity int, room_type text, status text);
create table public.bed (id uuid primary key, room_id uuid, bed_label text, status text, updated_at timestamptz default now());
create table public.resident (id uuid primary key, first_name text, last_name text, gender text, status text, assigned_facility_id uuid, assigned_bed_id uuid, assigned_room_id uuid, is_soft_deleted boolean default false, updated_at timestamptz default now());
create table public.assignment (id uuid primary key, resident_id uuid, bed_id uuid, status text, end_date date, updated_at timestamptz default now());
create function public.maintenance_review_scope_ok(p uuid) returns boolean language sql stable as $$ select true $$;
create function public.effective_actor_uuid(p uuid default null) returns uuid language sql stable as $$ select p $$;
create function public.overseer__is_leadership() returns boolean language sql stable as $$ select current_setting('test.role', true) = 'lead' $$;
create function public.overseer__is_overseer() returns boolean language sql stable as $$ select current_setting('test.role', true) = 'overseer' $$;
create function public.overseer__home_ok(p uuid) returns boolean language sql stable as $$ select true $$;
create function public.overseer_lock_applies() returns boolean language sql stable as $$ select current_setting('test.role', true) = 'overseer' $$;
create function public.can_change_resident_records() returns boolean language sql stable as $$ select false $$;
grant execute on all functions in schema public to authenticated;
insert into public.facility values ('aaaaaaaa-0000-0000-0000-000000000001'),('bbbbbbbb-0000-0000-0000-000000000002');
insert into public.user_profile values ('99999999-0000-0000-0000-000000000001','Lee','Lead',null);
insert into public.room values
 ('00000000-0000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-000000000001','1',1,'private','active'),
 ('00000000-0000-0000-0000-0000000000a2','aaaaaaaa-0000-0000-0000-000000000001','2',2,'shared_female','active'),
 ('00000000-0000-0000-0000-0000000000b1','bbbbbbbb-0000-0000-0000-000000000002','9',1,'private','active');
insert into public.bed values
 ('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000a1','A','occupied'),
 ('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000000a2','A','occupied'),
 ('10000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-0000000000a2','B','vacant'),
 ('10000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-0000000000b1','A','vacant');
insert into public.resident values
 ('20000000-0000-0000-0000-000000000001','Man','One','male','active','aaaaaaaa-0000-0000-0000-000000000001',null,null,false),
 ('20000000-0000-0000-0000-000000000002','Woman','Two','female','active','aaaaaaaa-0000-0000-0000-000000000001',null,null,false),
 ('20000000-0000-0000-0000-000000000003','Nobed','Three','female','active','aaaaaaaa-0000-0000-0000-000000000001',null,null,false);
insert into public.assignment values
 ('30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','active',null),
 ('30000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','active',null);

create table if not exists public.lead (id uuid primary key default gen_random_uuid(), target_bed_id uuid, status text);
