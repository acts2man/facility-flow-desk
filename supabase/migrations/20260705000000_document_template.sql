-- Admission Packet Generator — Piece 1: versioned template schema + storage bucket.
--
-- `document_template` is the versioned master-template registry for the admission
-- packet generator. Each row points at a .docx merge template in the private
-- `document-templates` Storage bucket, records the merge tokens it expects, and
-- carries a version chain so a form/variant can be re-uploaded without losing
-- history. Exactly one row per (form_type, variant) is flagged `is_current`.
--
-- RUN THIS IN THE SUPABASE SQL EDITOR FIRST — before the generator/Template
-- Manager frontend that reads this table is published. See
-- docs/document_generator/piece1_apply.md for the manual apply order (dry-run,
-- bucket, upload the nine .docx files, then run the seed).
--
-- Conventions adopted from recon of the existing schema:
--   * uuid PK via gen_random_uuid()  (pgcrypto — same as every other table here)
--   * updated_at maintained by the repo's standard public.set_updated_at() trigger
--   * RLS: read for authenticated; writes go through the Template Manager backend
--     / service role (which bypasses RLS), mirroring the "backend-only upload"
--     rule in src/SUPABASE_BUCKET_ARCHITECTURE.md
--
-- Idempotent: safe to re-run.

create extension if not exists pgcrypto;

-- 1. document_template --------------------------------------------------------
create table if not exists public.document_template (
  id                uuid primary key default gen_random_uuid(),
  form_type         text not null check (form_type in ('lic_604','admissions_addendum','fee_schedule','rate_disclosure','house_rules')),
  variant           text not null check (variant in ('private_pay','program_funded','shared')),
  version           integer not null default 1 check (version >= 1),
  is_current        boolean not null default true,
  storage_bucket    text not null default 'document-templates',
  storage_path      text not null,
  original_filename text not null,
  display_name      text not null,
  tokens            jsonb not null default '[]'::jsonb,
  notes             text,
  uploaded_by       uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint document_template_variant_form_ck check (
    (form_type = 'house_rules' and variant = 'shared')
    or (form_type <> 'house_rules' and variant in ('private_pay','program_funded'))
  )
);

-- exactly one current template per (form_type, variant)
create unique index if not exists document_template_current_uidx
  on public.document_template (form_type, variant) where is_current;

-- unique version per (form_type, variant)
create unique index if not exists document_template_version_uidx
  on public.document_template (form_type, variant, version);

-- 2. updated_at trigger — repo's standard public.set_updated_at() -------------
-- (defined in supabase/functions-snapshot/set_updated_at.sql; sets new.updated_at
--  = now() on every UPDATE.)
drop trigger if exists set_document_template_updated_at on public.document_template;
create trigger set_document_template_updated_at
  before update on public.document_template
  for each row execute function public.set_updated_at();

-- 3. RLS ----------------------------------------------------------------------
-- Read for any authenticated user (the generator + Template Manager read the
-- current templates). No authenticated write policy is granted, so INSERT/
-- UPDATE/DELETE can only be performed by the service role (which bypasses RLS)
-- via the Template Manager backend — consistent with the backend-only upload
-- rule for document buckets.
alter table public.document_template enable row level security;

drop policy if exists document_template_authenticated_read on public.document_template;
create policy document_template_authenticated_read on public.document_template
  for select to authenticated using (true);

-- 4. Storage bucket — private `document-templates` ----------------------------
-- Private (public = false): templates are internal config, not public assets.
-- Authenticated users may read (download) templates; writes go through the
-- Template Manager backend / service role (which bypasses RLS). If your project
-- forbids the app role from writing storage.objects policies, create the bucket
-- + policies from Dashboard → Storage instead (see the ops README).
insert into storage.buckets (id, name, public)
values ('document-templates', 'document-templates', false)
on conflict (id) do nothing;

drop policy if exists "document_templates_authenticated_read" on storage.objects;
create policy "document_templates_authenticated_read" on storage.objects
  for select to authenticated using (bucket_id = 'document-templates');

notify pgrst, 'reload schema';
