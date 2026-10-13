-- Minimal shapes of the tables 20261013171758_transportation_rides_phase1.sql
-- touches or references (read from live 2026-10-13). Nothing here touches the
-- live database.
\set ON_ERROR_STOP on

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create role anon nologin;
create role authenticated nologin;
create or replace function public.has_finance_access() returns boolean language sql stable as $$ select false $$;
create or replace function public.is_role_admin() returns boolean language sql stable as $$ select false $$;

create table public.vendor (
  id uuid primary key default gen_random_uuid(), name text not null, display_name text, legal_name text,
  dba_name text, is_1099 boolean default false, is_active boolean not null default true, w9_url text,
  w9_received_at date, staff_id uuid, tax_id_last4 text, notes text, created_by_user_id uuid, created_at timestamptz default now());
create table public.facility (id uuid primary key, name text, llc_id text);
create table public.room (id uuid primary key, facility_id uuid references public.facility(id));
create table public.bed (id uuid primary key, room_id uuid references public.room(id));
create table public.resident (id uuid primary key, first_name text, last_name text, llc_id text);
create table public.assignment (id uuid primary key, resident_id uuid, bed_id uuid references public.bed(id),
  start_date date, end_date date, status text, created_at timestamptz default now());
create table public.pni_transaction (id uuid primary key default gen_random_uuid(), resident_id uuid, llc_id text,
  txn_type text, amount numeric);
create table public.contractor_payment (id uuid primary key default gen_random_uuid(), vendor_id uuid, llc_id text,
  net_amount numeric);
create table public.resident_transportation (
  id uuid primary key default gen_random_uuid(), resident_id uuid, appointment_date date,
  status text default 'scheduled', notes text, transport_type text not null default 'motivecare',
  private_company text, private_company_other text);

insert into public.vendor (id, name, display_name, is_1099, w9_url, staff_id, created_at) values
  ('00000000-0000-0000-0000-00000000a001', 'Gina Walker', 'Gina Walker', true, null, null, '2026-01-01'),
  ('00000000-0000-0000-0000-00000000a002', 'Timoci Nakalevu', 'Timoci Nakalevu', true, null,
   '00000000-0000-0000-0000-00000000f001', '2026-01-01'),
  ('00000000-0000-0000-0000-00000000a003', 'COMPASS CARE RIDES LLC', 'COMPASS CARE RIDES LLC', true, null, null, '2025-01-01'),
  ('00000000-0000-0000-0000-00000000a004', 'Has W9', 'Has W9', true, 'https://x/w9.pdf', null, '2026-01-01'),
  ('00000000-0000-0000-0000-00000000a005', 'Bob Driver', 'Bob Driver', false, null, null, '2026-01-01');
-- Live shape: the real Compass payee is an individual's vendor row whose LEGAL
-- name is the LLC and which carries the tax id; an older, empty duplicate
-- carries the LLC as its display name. The tax-id row must win.
insert into public.vendor (id, name, display_name, legal_name, dba_name, is_1099, tax_id_last4, created_at) values
  ('00000000-0000-0000-0000-00000000a006', 'Goutham Rattu', 'Goutham Rattu', 'Compass Care Rides LLC',
   'Compass Care Rides', true, '1234', '2026-05-30');

insert into public.facility values
  ('00000000-0000-0000-0000-0000000000f1', 'Oak', 'LLC-0001'),
  ('00000000-0000-0000-0000-0000000000f2', 'Elm', 'LLC-0002');
insert into public.room values
  ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-0000000000f1'),
  ('00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-0000000000f2');
insert into public.bed values
  ('00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-000000000101'),
  ('00000000-0000-0000-0000-0000000001b1', '00000000-0000-0000-0000-000000000102');
insert into public.resident values
  ('00000000-0000-0000-0000-0000000002e1', 'Ann', 'Moved', 'LLC-0009'),
  ('00000000-0000-0000-0000-0000000002e2', 'Ned', 'NoBed', 'LLC-0007');
-- Ann: Oak until Oct 10, Elm from Oct 11.
insert into public.assignment values
  ('00000000-0000-0000-0000-0000000003a1', '00000000-0000-0000-0000-0000000002e1', '00000000-0000-0000-0000-0000000001a1',
   '2026-01-01', '2026-10-10', 'completed', '2026-01-01'),
  ('00000000-0000-0000-0000-0000000003a2', '00000000-0000-0000-0000-0000000002e1', '00000000-0000-0000-0000-0000000001b1',
   '2026-10-11', null, 'active', '2026-10-11');

insert into public.resident_transportation (id, resident_id, appointment_date, transport_type) values
  ('00000000-0000-0000-0000-0000000009a1', '00000000-0000-0000-0000-0000000002e1', '2026-09-01', 'motivecare');
