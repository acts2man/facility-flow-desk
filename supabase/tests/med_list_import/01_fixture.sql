-- Minimal stand-ins for the live objects the med-list migration reads. Throwaway local cluster only. All data invented.
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema storage;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public, storage to anon, authenticated, service_role;
grant execute on function auth.uid() to public;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (bucket_id text, name text, owner uuid, owner_id text);
alter table storage.objects enable row level security;
create table public.resident (id uuid primary key, first_name text, last_name text);
create table public.medication (id uuid primary key default gen_random_uuid(), resident_id uuid, medication_name text, dosage text,
  frequency text, route text, prescribing_physician text, start_date date, end_date date, status text default 'active',
  created_at timestamptz default now(), updated_at timestamptz default now());
-- who is 'edit' level and who may see a resident as an overseer: tables stand in for the real role logic
create table public.t_edit (uid uuid);
create table public.t_overseer (uid uuid, resident_id uuid);
create function public.medication_access_level() returns text language sql stable as
  $$ select case when exists (select 1 from t_edit where uid = auth.uid()) then 'edit' end $$;
create function public.overseer_can_access_resident(p text) returns boolean language sql stable as
  $$ select exists (select 1 from t_overseer where uid = auth.uid() and resident_id::text = p) $$;
grant all on all tables in schema public to authenticated, service_role;
grant execute on all functions in schema public to authenticated, service_role;
