-- Minimal shapes of the tables 20261012133304_lead_tentative_hold.sql touches
-- or references (read from live 2026-10-12), plus auth.uid() / user_profile
-- for the audit actor. Nothing here touches the live database.
\set ON_ERROR_STOP on

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create role anon nologin;
create role authenticated nologin;

create table public.facility (id uuid primary key, name text not null, status text);
create table public.room (id uuid primary key, facility_id uuid not null references public.facility(id) on delete restrict,
  room_number text, room_type text, status text);
create table public.bed (id uuid primary key, room_id uuid not null references public.room(id) on delete restrict,
  bed_label text, status text);
create table public.resident (id uuid primary key, first_name text, last_name text, gender text);
create table public.assignment (id uuid primary key, resident_id uuid references public.resident(id),
  bed_id uuid references public.bed(id), status text);
create table public.user_profile (id uuid primary key, email text, first_name text, last_name text, display_name text);
create table public.audit_log (
  id uuid primary key default gen_random_uuid(), occurred_at timestamptz not null, actor_id uuid, actor_email text,
  actor_name text, source text not null, event_category text not null, action text not null, entity_type text,
  entity_id text, resident_id text, field_changes jsonb, ip_address text, user_agent text, notes text);
create table public.lead (
  id uuid primary key default gen_random_uuid(),
  first_name text not null, last_name text not null,
  status text not null default 'lead',
  target_facility_id uuid references public.facility(id) on delete set null,
  constraint lead_status_check check (status = any (array['lead','pre_assessment','full_assessment','facility_tour',
    'decision','placed','on_hold_recheck','closed_lost']))
);

insert into public.facility values
  ('00000000-0000-0000-0000-0000000000f1', 'Oak', 'active'),
  ('00000000-0000-0000-0000-0000000000f2', 'Elm', 'active');
-- Oak: room 1 (beds a1 vacant, a2 occupied), room 2 (bed b1). Elm: room 3 (bed c1).
insert into public.room values
  ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-0000000000f1', '1', 'shared_male', 'active'),
  ('00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-0000000000f1', '2', 'private', 'active'),
  ('00000000-0000-0000-0000-000000000103', '00000000-0000-0000-0000-0000000000f2', '3', 'shared_female', 'active'),
  ('00000000-0000-0000-0000-000000000104', '00000000-0000-0000-0000-0000000000f1', '9', 'private', 'inactive');
insert into public.bed values
  ('00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-000000000101', 'A', 'vacant'),
  ('00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-000000000101', 'B', 'occupied'),
  ('00000000-0000-0000-0000-0000000001b1', '00000000-0000-0000-0000-000000000102', 'A', 'vacant'),
  ('00000000-0000-0000-0000-0000000001c1', '00000000-0000-0000-0000-000000000103', 'A', 'vacant');
insert into public.resident values
  ('00000000-0000-0000-0000-0000000002e1', 'Moving', 'Out', 'male');
insert into public.assignment values
  ('00000000-0000-0000-0000-0000000003a1', '00000000-0000-0000-0000-0000000002e1', '00000000-0000-0000-0000-0000000001a2', 'active');
insert into public.user_profile values
  ('00000000-0000-0000-0000-0000000004a1', 'pat@example.com', 'Pat', 'Placer', null);
insert into public.lead (id, first_name, last_name, status, target_facility_id) values
  ('00000000-0000-0000-0000-0000000005e1', 'Jane', 'Doe', 'full_assessment', '00000000-0000-0000-0000-0000000000f1'),
  ('00000000-0000-0000-0000-0000000005e2', 'Sam', 'Roe', 'decision', '00000000-0000-0000-0000-0000000000f1'),
  ('00000000-0000-0000-0000-0000000005e3', 'Old', 'Lead', 'placed', null);
