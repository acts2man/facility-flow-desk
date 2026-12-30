-- Added after 20261230104500 is applied: the extra shapes 20261230161500 / 20261230161600 read. Nothing here is live data.
create table if not exists public.llc (llc_id text primary key, name text);
alter table public.facility add column if not exists llc_id text;
alter table public.facility add column if not exists home_number text;
alter table public.task add column if not exists reviewer_id uuid;
alter table public.task add column if not exists created_at timestamptz default now();
create or replace function public.normalize_role(r text) returns text language sql immutable as $$ select lower(btrim(r)) $$;
alter table public.functional_assignment alter column additional_roles type jsonb using to_jsonb(additional_roles);
alter table public.system_alert add column if not exists resolved_at timestamptz; -- live has it (facility_visit_delete resolves alerts)
