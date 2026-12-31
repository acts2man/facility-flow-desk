-- The tables the new rule reads, with live's column types (read 2026-12-30), only where the base build does not have them.
create table if not exists public.room (id uuid primary key default gen_random_uuid(), facility_id uuid, room_type text, status text);
alter table public.room add column if not exists facility_id uuid;
alter table public.room add column if not exists room_type text;
alter table public.room add column if not exists status text;
create table if not exists public.home_setup (facility_id uuid primary key, bathrooms smallint, living_rooms smallint, staff_rooms smallint);
alter table public.home_setup add column if not exists living_rooms smallint;
alter table public.home_setup add column if not exists staff_rooms smallint;
