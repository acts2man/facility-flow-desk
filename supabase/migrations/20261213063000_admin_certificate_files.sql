-- Administrator Certificates: certificate FILES (database part). No screen is part of this file.
--
-- WHAT IT ADDS
--   1. A PRIVATE storage bucket "admin-certificate-files" (public = false, 10 MB per file, PDF / PNG / JPEG only).
--   2. public.admin_cert_file: the history of files uploaded for a certificate. One row per uploaded file; at most ONE
--      current file per certificate (partial unique index). A replaced file keeps its row and its bytes.
--   3. Two storage.objects policies for that bucket only: read and add. There is NO change policy and NO removal policy,
--      so no browser role can replace or remove a stored file (the same pattern as licensing-documents).
--
-- WHAT IT DOES NOT TOUCH
--   admin_certificate.certificate_file_url stays in place, unchanged (no column is added, altered or removed on any
--   existing table). The public bucket care-home-files, its policies and its files are not read, copied, moved or changed.
--   staff_sensitive_document, the PIN-locked document flow and every facility table are not touched.
--
-- ACCESS (CLAUDE.md section 0B, secure by default)
--   Everything is limited to public.is_admin_cert_access(): an active login whose PRIMARY functional role is
--   executive_director, app_manager, home_director, compliance_manager or office_manager (the gate created by
--   20261212153500_admin_certificates_tables; this file does not redefine it). anon and PUBLIC hold nothing.
--     admin_cert_file   read: the five seats.  add: the five seats.  change: the five seats may ONLY mark a current file
--                       replaced (is_current true -> false; replaced_at is stamped by the database). Every other column is
--                       refused twice: the column grant covers is_current and replaced_at only, and a trigger refuses any
--                       other change and refuses bringing a replaced file back. No removal grant and no removal policy.
--     storage objects   read (which includes making a signed link) and add: the five seats, this bucket only.
--   uploaded_by (effective_actor_uuid of the real login) and uploaded_at are stamped by the database on a signed-in
--   insert, and a client-supplied value is overwritten, like admin_cert_update. A signed-in insert is always the current
--   file; if the certificate already has a current file the insert fails on the unique index (23505), so the screen marks
--   the old file replaced first.
--   The administrator overseer lock on storage.objects (overseer_files_lock_*) is restrictive and is not changed; an
--   overseer does not pass the gate above, so she gets nothing here.
--
-- NOT ENFORCED HERE (said so nobody has to discover it)
--   * The database does not check that storage_path points at an object that exists. It checks only that the path sits
--     in that certificate's own folder ("<certificate id>/...").
--   * Row security is row-level: a seat that may read a file row reads every column of it.
--
-- Version stamp is later than the live ledger max when written (20261212194700, read 2026-12-13). Re-check the ledger
-- right before merging (CLAUDE.md section 0A rule 3). Pinned by src/lib/__tests__/adminCertFilesSchema.test.js.
-- Rollback: supabase/rollbacks/20261213063000_rollback_admin_certificate_files.sql

-- ── 1. Dependency check
-- This file sits on top of 20261212153500_admin_certificates_tables. Refuse to run without its table and its gate.
do $guard$
begin
  if to_regclass('public.admin_certificate') is null or to_regprocedure('public.is_admin_cert_access()') is null then
    raise exception 'admin_certificate / is_admin_cert_access() not found: 20261212153500_admin_certificates_tables must be applied first';
  end if;
end
$guard$;

-- ── 2. Private bucket

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('admin-certificate-files', 'admin-certificate-files', false, 10485760, array['application/pdf', 'image/png', 'image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- ── 3. File history table

create table public.admin_cert_file (
  id              uuid primary key default gen_random_uuid(),
  certificate_id  uuid not null references public.admin_certificate(id) on delete restrict,
  storage_path    text not null,
  file_name       text not null check (length(btrim(file_name)) > 0),
  mime_type       text not null check (mime_type in ('application/pdf', 'image/png', 'image/jpeg')),
  size_bytes      bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  uploaded_by     uuid,
  uploaded_at     timestamptz not null default now(),
  is_current      boolean not null default true,
  replaced_at     timestamptz,
  constraint admin_cert_file_storage_path_uniq unique (storage_path),
  constraint admin_cert_file_path_in_certificate_folder
    check (length(storage_path) > 37 and left(storage_path, 37) = certificate_id::text || '/'),
  constraint admin_cert_file_current_or_replaced check (is_current = (replaced_at is null))
);
comment on table public.admin_cert_file is
  'History of files uploaded for an Administrator Certificate. Bytes live in the PRIVATE bucket admin-certificate-files and are opened only through a short signed link; this table stores storage_path, never a link. One current file per certificate (partial unique index); a replaced file keeps its row. is_admin_cert_access() only. Signed-in logins may add a row and mark a current row replaced, nothing else. No removal grant.';
comment on column public.admin_cert_file.storage_path is
  'Object name inside the admin-certificate-files bucket: <certificate id>/<timestamp>-<file name>. Must sit in the certificate''s own folder.';
comment on column public.admin_cert_file.uploaded_by is
  'Stamped by the database on a signed-in insert (effective_actor_uuid of the real login). A client-supplied value is overwritten.';
comment on column public.admin_cert_file.replaced_at is
  'Stamped by the database when a signed-in login marks the file replaced. NULL exactly while is_current is true.';
create unique index admin_cert_file_one_current_per_certificate on public.admin_cert_file (certificate_id) where is_current;
create index admin_cert_file_certificate_idx on public.admin_cert_file (certificate_id, uploaded_at desc);

-- ── 4. Stamps and the "mark replaced only" rule

-- SECURITY INVOKER. For a signed-in insert the uploader and time come from the database, never from the browser, and
-- the new row is always the current file. "Who" uses the attribution mapping; the policies read the real auth.uid().
create or replace function public.admin_cert_file_stamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    new.uploaded_by := public.effective_actor_uuid(auth.uid());
    new.uploaded_at := now();
    new.is_current  := true;
    new.replaced_at := null;
  end if;
  return new;
end;
$$;
revoke all on function public.admin_cert_file_stamp() from public, anon, authenticated;
create trigger admin_cert_file_stamp before insert on public.admin_cert_file
  for each row execute function public.admin_cert_file_stamp();

-- SECURITY INVOKER. A signed-in login may do exactly one thing to an existing row: mark a current file replaced.
create or replace function public.admin_cert_file_replace_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    if (new.id, new.certificate_id, new.storage_path, new.file_name, new.mime_type, new.size_bytes, new.uploaded_by, new.uploaded_at)
       is distinct from
       (old.id, old.certificate_id, old.storage_path, old.file_name, old.mime_type, old.size_bytes, old.uploaded_by, old.uploaded_at) then
      raise exception 'A certificate file record cannot be edited. It can only be marked replaced.' using errcode = '42501';
    end if;
    if not old.is_current or new.is_current is not false then
      raise exception 'A certificate file can only be marked replaced, once.' using errcode = '42501';
    end if;
    new.replaced_at := now();
  end if;
  return new;
end;
$$;
revoke all on function public.admin_cert_file_replace_only() from public, anon, authenticated;
create trigger admin_cert_file_replace_only before update on public.admin_cert_file
  for each row execute function public.admin_cert_file_replace_only();

-- ── 5. Row security and grants on the table

alter table public.admin_cert_file enable row level security;

revoke all on public.admin_cert_file from public, anon, authenticated;

grant select, insert on public.admin_cert_file to authenticated;
grant update (is_current, replaced_at) on public.admin_cert_file to authenticated;

create policy admin_cert_file_select on public.admin_cert_file
  for select to authenticated using ((select public.is_admin_cert_access()));
create policy admin_cert_file_insert on public.admin_cert_file
  for insert to authenticated with check ((select public.is_admin_cert_access()));
create policy admin_cert_file_update on public.admin_cert_file
  for update to authenticated using ((select public.is_admin_cert_access())) with check ((select public.is_admin_cert_access()));

-- ── 6. Storage policies for the new bucket only
-- Read (which includes making a signed link) and add. No change policy and no removal policy: a stored file stays.

create policy "admin_certificate_files_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'admin-certificate-files' and (select public.is_admin_cert_access()));

create policy "admin_certificate_files_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'admin-certificate-files' and (select public.is_admin_cert_access()));

notify pgrst, 'reload schema';
