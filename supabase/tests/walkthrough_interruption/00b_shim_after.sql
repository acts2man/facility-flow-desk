-- Throwaway-cluster shim, part 2: what the Slice 1 core / S1 rules / visit migrations read that PR #1422's fixture does not create.
-- Same shapes as the visit proof's fixture (supabase/tests/visit/00_local_fixture.sql); columns are added, none is changed.
\set ON_ERROR_STOP on
alter table public.facility add column if not exists home_number text;
alter table public.facility add column if not exists facility_type text;
alter table public.facility add column if not exists status text default 'active';
alter table public.facility add column if not exists llc_id text;
alter table public.user_profile add column if not exists display_name text;
create table if not exists public.user_facility_access (user_id uuid, user_email text, facility_id uuid);
create table if not exists public.holidays (holiday_date date primary key);
create table if not exists public.communication_thread (id uuid primary key default gen_random_uuid(), subject text);
grant usage on schema public to anon, authenticated, service_role;
