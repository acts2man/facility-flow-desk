-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- One document table for the whole facility. Uploaded at the point of use
-- (Insurance tab, Lease tab, etc) via entity_type + entity_id; the Documents
-- tab reads the same rows filtered only by facility_id.

create table if not exists public.facility_document (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facility(id) on delete cascade,

  -- where it was uploaded from. 'general' = straight to the Documents tab.
  entity_type text not null default 'general' check (entity_type in
    ('general','insurance_policy','lease','license','utility_account','association',
     'service_contract','maintenance','licensing_visit')),
  entity_id uuid,

  document_type text check (document_type in
    ('lease_agreement','lease_amendment','insurance_policy','certificate_of_insurance',
     'admin_certificate','background_clearance','lic500','business_license','ccld_license',
     'fire_clearance','inspection_report','deficiency_notice','plan_of_correction',
     'civil_penalty','invoice','receipt','warranty','service_agreement','utility_bill',
     'photo','correspondence','other')),

  title text,
  file_name text not null,
  storage_bucket text not null default 'facility-documents',
  storage_path text not null,
  mime_type text,
  file_size_bytes bigint,

  document_date date,
  expiration_date date,

  uploaded_by_user_id uuid,
  uploaded_by_email text,
  uploaded_at timestamptz not null default now(),

  is_archived boolean not null default false,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint chk_facdoc_entity check (entity_type = 'general' or entity_id is not null)
);

create index if not exists idx_facdoc_facility on public.facility_document(facility_id) where is_archived = false;
create index if not exists idx_facdoc_entity on public.facility_document(entity_type, entity_id);
create index if not exists idx_facdoc_expiration on public.facility_document(expiration_date) where is_archived = false;
create index if not exists idx_facdoc_type on public.facility_document(document_type);

drop trigger if exists trg_facility_document_updated_at on public.facility_document;
create trigger trg_facility_document_updated_at before update on public.facility_document
  for each row execute function public.set_updated_at();

alter table public.facility_document enable row level security;
drop policy if exists facility_document_authenticated_all on public.facility_document;
create policy facility_document_authenticated_all on public.facility_document
  for all to authenticated using (true) with check (true);

-- The bucket is empty, so locking it down breaks nothing.
update storage.buckets set public = false where id = 'facility-documents';

drop policy if exists facility_documents_auth_read on storage.objects;
create policy facility_documents_auth_read on storage.objects
  for select to authenticated using (bucket_id = 'facility-documents');

drop policy if exists facility_documents_auth_insert on storage.objects;
create policy facility_documents_auth_insert on storage.objects
  for insert to authenticated with check (bucket_id = 'facility-documents');

drop policy if exists facility_documents_auth_update on storage.objects;
create policy facility_documents_auth_update on storage.objects
  for update to authenticated using (bucket_id = 'facility-documents');

drop policy if exists facility_documents_auth_delete on storage.objects;
create policy facility_documents_auth_delete on storage.objects
  for delete to authenticated using (bucket_id = 'facility-documents');

notify pgrst, 'reload schema';
