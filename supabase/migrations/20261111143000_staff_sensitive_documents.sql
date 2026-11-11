-- PIN-locked staff documents: the W-9 and ACH Info tabs on the staff profile.
--
-- Rule (owner, 2026-11-11): the FIRST file saved on a tab needs no PIN; once a
-- file exists on that tab, opening, adding another or deleting needs the app's
-- one 6-digit PIN. File names are never shown.
--
-- Built the same way as the resident ACH / Credit Card form
-- (20261007021930_pin_locked_sensitive_documents.sql) and REUSES its PIN, its
-- role check and its lockout. Nothing in that migration is changed.
--
-- What this adds, and nothing else:
--   * a PRIVATE storage bucket, staff-sensitive-documents. Like the resident
--     bucket it gets no storage policy, so anon and authenticated can't read,
--     list or write it. Only the service role (the sensitive-doc-access edge
--     function) touches it.
--   * staff_sensitive_document: storage path, original file name and type for
--     one locked file. No grants to anon/authenticated, so the path and the
--     file name can't be read by a browser.
--   * staff_sensitive_doc_access_log: upload / view / delete audit rows. Read
--     only for the unlock roles; only the service role writes. (PIN unlocks and
--     wrong PINs are already logged by the shared PIN check in
--     sensitive_doc_access_log, with this table's document id.)
--   * staff_sensitive_docs_list(staff_id): what the page may show about a
--     staff member's locked files: id, type and who/when. Never a name or path.
--
-- Existing staff documents (care_home_file), the resident bucket, the PIN
-- tables and every PIN function are not modified.

-- ── Bucket ──────────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('staff-sensitive-documents', 'staff-sensitive-documents', false, 10485760,
        array['application/pdf', 'image/png', 'image/jpeg'])
on conflict (id) do update set public = false;

-- ── Tables ──────────────────────────────────────────────────────────────────
-- Keep doc_type in sync with src/lib/staffSensitiveDocTypes.js and
-- supabase/functions/sensitive-doc-access/index.ts (STAFF_DOC_TYPES).
create table if not exists public.staff_sensitive_document (
  id                 uuid primary key default gen_random_uuid(),
  staff_id           uuid not null references public.staff(id) on delete cascade,
  doc_type           text not null check (doc_type in ('w9', 'ach')),
  storage_path       text not null unique,
  original_file_name text,
  content_type       text,
  size_bytes         bigint,
  uploaded_by        uuid,
  uploaded_by_email  text,
  created_at         timestamptz not null default now()
);
create index if not exists staff_sensitive_document_staff_idx
  on public.staff_sensitive_document (staff_id, doc_type, created_at);

create table if not exists public.staff_sensitive_doc_access_log (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid,
  user_email  text,
  action      text not null check (action in ('upload', 'view', 'delete')),
  staff_id    uuid,
  document_id uuid,
  doc_type    text,
  first_save  boolean not null default false,
  success     boolean not null,
  created_at  timestamptz not null default now()
);
create index if not exists staff_sensitive_doc_access_log_staff_idx
  on public.staff_sensitive_doc_access_log (staff_id, created_at desc);

alter table public.staff_sensitive_document        enable row level security;
alter table public.staff_sensitive_doc_access_log  enable row level security;

-- Supabase's default privileges grant ALL on new public tables to anon and
-- authenticated. Take that back.
revoke all on public.staff_sensitive_document       from anon, authenticated;
revoke all on public.staff_sensitive_doc_access_log from anon, authenticated;
grant select on public.staff_sensitive_doc_access_log to authenticated;

drop policy if exists staff_sensitive_doc_access_log_read on public.staff_sensitive_doc_access_log;
create policy staff_sensitive_doc_access_log_read on public.staff_sensitive_doc_access_log
  for select to authenticated using (public._can_access_sensitive_docs());

-- ── What the page may know about the locked files ───────────────────────────
-- Same roles as every other locked document (_can_access_sensitive_docs(), the
-- one place to change that list). Anyone else gets an error, not an empty list,
-- so the page can say "no access" instead of "no files".
create or replace function public.staff_sensitive_docs_list(p_staff_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not _can_access_sensitive_docs() then
    return jsonb_build_object('error', 'not_authorized');
  end if;
  return jsonb_build_object(
    'success', true,
    'docs', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id,
               'doc_type', d.doc_type,
               'created_at', d.created_at,
               'uploaded_by_email', d.uploaded_by_email)
             order by d.created_at desc)
        from staff_sensitive_document d
       where d.staff_id = p_staff_id), '[]'::jsonb));
end;
$$;

revoke all on function public.staff_sensitive_docs_list(uuid) from public, anon;
grant execute on function public.staff_sensitive_docs_list(uuid) to authenticated;

notify pgrst, 'reload schema';
