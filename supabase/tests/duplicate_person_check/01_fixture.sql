-- Minimal shapes of the live tables the duplicate person check reads/writes.
-- Throwaway cluster only (scripts/verify-duplicate-person-check-sql.sh).
create extension if not exists pg_trgm;
create extension if not exists fuzzystrmatch;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create table public.user_profile (id uuid primary key, email text, first_name text, last_name text, display_name text);
create table public.facility (id uuid primary key default gen_random_uuid(), name text, home_number text);
create table public.room (id uuid primary key default gen_random_uuid(), facility_id uuid references facility(id));
create table public.bed (id uuid primary key default gen_random_uuid(), room_id uuid references room(id));
create table public.resident (
  id uuid primary key default gen_random_uuid(),
  first_name text, middle_name text, last_name text, date_of_birth date,
  status text, is_soft_deleted boolean default false,
  assigned_facility_id uuid, llc_id text, discharge_date date,
  created_at timestamptz default now());
create table public.lead (
  id uuid primary key default gen_random_uuid(),
  first_name text, last_name text, date_of_birth date, notes text,
  status text default 'lead', converted_resident_id uuid references resident(id) on delete set null,
  created_at timestamptz default now());
create table public.assignment (
  id uuid primary key default gen_random_uuid(), resident_id uuid references resident(id),
  bed_id uuid references bed(id), start_date date, end_date date, status text,
  created_at timestamptz default now());
create table public.resident_note (
  id uuid primary key default gen_random_uuid(), resident_id uuid references resident(id) on delete cascade,
  llc_id text, note_type text not null, body text, author_user_id uuid references user_profile(id),
  author_role text, pinned boolean default false, created_at timestamptz default now());

-- Fixture rows
insert into user_profile (id, email, display_name) values
  ('00000000-0000-0000-0000-0000000000a1', 'rsc@example.com', 'Rita Coordinator');
insert into facility (id, name, home_number) values
  ('00000000-0000-0000-0000-0000000000f1', '#12 Sunrise Care', '12'),
  ('00000000-0000-0000-0000-0000000000f2', '#7 Oak House', '7');
insert into room (id, facility_id) values
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000f1'),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000f2');
insert into bed (id, room_id) values
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000c2');
-- The real case: active resident "George Marquez " / "Ibarra"
insert into resident (id, first_name, last_name, date_of_birth, status) values
  ('00000000-0000-0000-0000-000000000001', 'George Marquez ', 'Ibarra', '1962-05-28', 'active'),
  ('00000000-0000-0000-0000-000000000002', 'Dorothy', 'Whitfield', '1940-02-11', 'discharged'),
  ('00000000-0000-0000-0000-000000000003', 'Maria', 'De La Cruz', '1950-07-04', 'active'),
  ('00000000-0000-0000-0000-000000000004', 'Soft', 'Deleted', '1955-01-01', 'active');
update resident set discharge_date = '2026-08-15' where id = '00000000-0000-0000-0000-000000000002';
update resident set is_soft_deleted = true where id = '00000000-0000-0000-0000-000000000004';
insert into assignment (resident_id, bed_id, start_date, end_date, status) values
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000b1', '2026-06-01', null, 'active'),
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000b2', '2025-01-01', '2026-08-15', 'completed');
-- Leads: George's placed lead (covered by his resident) and an open lead
insert into lead (id, first_name, last_name, date_of_birth, status, converted_resident_id) values
  ('00000000-0000-0000-0000-00000000000a', 'George Marquez ', 'Ibarra', '1962-05-28', 'placed', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-00000000000b', 'Harold', 'Nguyen', '1948-03-09', 'full_assessment', null),
  ('00000000-0000-0000-0000-00000000000c', 'Closed', 'Lostperson', '1949-09-09', 'closed_lost', null);
