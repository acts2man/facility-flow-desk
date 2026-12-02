-- A throwaway model of public.medication in its CURRENT live shape, just enough to prove the pharmacy-fields migration and its rollback.
-- Live column list: read from live 2026-12-02 (information_schema.columns): id uuid NOT NULL, then resident_id uuid, medication_name,
-- dosage, frequency, route, prescribing_physician (text), start_date, end_date (date), status (text), created_at, updated_at (timestamptz),
-- all nullable. Row security ON with one open authenticated_all policy and table-level grants to authenticated: that is how the medication
-- access migration of 2026-12-04 describes live today (REPORTED by that file's header, not re-read). The point of the fixture is that the
-- migration must leave WHATEVER policies and grants exist exactly as they are, so the proof compares before and after rather than
-- trusting this model.
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;
grant usage on schema public to anon, authenticated, service_role;

create table public.medication (
  id                    uuid primary key default gen_random_uuid(),
  resident_id           uuid,
  medication_name       text,
  dosage                text,
  frequency             text,
  route                 text,
  prescribing_physician text,
  start_date            date,
  end_date              date,
  status                text,
  created_at            timestamptz default now(),
  updated_at            timestamptz default now()
);
alter table public.medication enable row level security;
create policy authenticated_all on public.medication for all to authenticated using (true) with check (true);
grant select, insert, update, delete on public.medication to authenticated;
-- a second policy and a service_role grant, so "policies and grants unchanged" is compared over more than one entry
create policy medication_service_read on public.medication for select to service_role using (true);
grant select, insert, update, delete on public.medication to service_role;

insert into public.medication (id, resident_id, medication_name, dosage, frequency, route, prescribing_physician, start_date, end_date, status) values
  ('a0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'Lisinopril',  '10mg',  'Daily',       'oral',      'Dr. Reyes', '2026-01-05', null,         'active'),
  ('a0000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000001', 'Tramadol',    '50mg',  'Every 6 hrs', 'oral',      null,        '2026-02-01', '2026-03-01', 'discontinued'),
  ('a0000000-0000-0000-0000-000000000003', 'b0000000-0000-0000-0000-000000000002', 'Albuterol',   '2 puffs','As needed',  'inhaled',   'Dr. Lim',   '2026-03-10', null,         'active');
