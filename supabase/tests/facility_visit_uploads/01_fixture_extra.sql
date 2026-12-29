-- Added to supabase/tests/facility_visits/01_fixture.sql after 20261222093100 is applied: the shapes
-- 20261230101500 and 20261230104500 read. Nothing here is live data.
create schema if not exists storage;
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text);
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
alter table storage.objects enable row level security;
create policy objs_all on storage.objects for all to authenticated using (true) with check (true);
grant usage on schema storage to authenticated; grant all on storage.objects to authenticated;
create function public.overseer_folder_home_ok(p_name text) returns boolean language sql stable security definer set search_path = public as $$
  select case when split_part(p_name, '/', 1) ~ '^[0-9a-f-]{36}$'
              then public.overseer_home_facility_ok(split_part(p_name, '/', 1)::uuid) else false end $$;
create table public.facility_document (id uuid primary key default gen_random_uuid(), facility_id uuid not null,
  entity_type text not null default 'general', entity_id uuid, document_type text, title text, file_name text not null,
  storage_bucket text not null default 'facility-documents', storage_path text not null, mime_type text, file_size_bytes bigint,
  uploaded_by_user_id uuid, uploaded_by_email text);
alter table public.facility_document enable row level security;
create policy fd_all on public.facility_document for all to authenticated using (true) with check (true);
create policy facility_document_overseer_no_delete on public.facility_document as restrictive for delete to authenticated
  using (not (select public.overseer_lock_applies()));
grant all on public.facility_document to authenticated;
create policy facility_documents_licensing_visit_access on storage.objects as restrictive for all to authenticated
  using (bucket_id is distinct from 'facility-documents' or (storage.foldername(name))[2] is distinct from 'licensing_visit' or public.is_facility_licensing_access())
  with check (bucket_id is distinct from 'facility-documents' or (storage.foldername(name))[2] is distinct from 'licensing_visit' or public.is_facility_licensing_access());
create policy facility_document_licensing_visit_access on public.facility_document as restrictive for all to authenticated
  using (entity_type is distinct from 'licensing_visit' or public.is_facility_licensing_access())
  with check (entity_type is distinct from 'licensing_visit' or public.is_facility_licensing_access());

create table public.staff (id uuid primary key, first_name text, last_name text, role text, status text, contact_email text, assigned_facility_id uuid);
create table public.staff_role_assignment (id uuid primary key default gen_random_uuid(), staff_id uuid, facility_id uuid, staff_role text, status text);
create table public.admin_cert_person (id uuid primary key, staff_id uuid);
create table public.admin_certificate (id uuid primary key, person_id uuid);
create table public.admin_cert_home (id uuid primary key default gen_random_uuid(), certificate_id uuid, facility_id uuid, is_on_record boolean);
alter table public.user_profile add column if not exists created_at timestamptz default now();
