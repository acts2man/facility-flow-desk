-- Dropbox import landing page (Executive group): one private place for files imported from Dropbox that do not
-- clearly belong to a resident, staff member, home or company, so nothing is lost while leadership decides.
--
-- WHO CAN READ, WRITE AND DELETE: an active login whose PRIMARY functional role is executive_director or app_manager
-- (public.can_use_dropbox_import(); client twin DROPBOX_IMPORT_ROLES in src/lib/permissions.js, compared by
-- dropboxImport.test.js). Everyone else, and anon, gets zero rows, a refused insert (42501) and deletes that match nothing.
-- Delete is deliberate (owner decision): a file nobody needs can be removed from the screen, row and stored object.
-- Secure by default (CLAUDE.md 0B): row security on, anon/PUBLIC revoked, TRUNCATE/REFERENCES/TRIGGER revoked, one
-- policy per command, private bucket, objects reachable only through the gate.

create or replace function public.can_use_dropbox_import()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and coalesce(up.is_active, false)
      and public.normalize_role(fa.assigned_role) = any (array['executive_director', 'app_manager'])
  );
$$;

revoke all on function public.can_use_dropbox_import() from public, anon;
grant execute on function public.can_use_dropbox_import() to authenticated, service_role;

create table if not exists public.dropbox_import_file (
  id                uuid primary key default gen_random_uuid(),
  title             text not null check (length(btrim(title)) > 0),
  dropbox_folder    text,
  dropbox_path      text,
  file_name         text not null,
  storage_bucket    text not null default 'dropbox-import' check (storage_bucket = 'dropbox-import'),
  storage_path      text not null unique,
  mime_type         text,
  file_size_bytes   bigint check (file_size_bytes is null or file_size_bytes >= 0),
  notes             text,
  source            text not null default 'dropbox_import',
  uploaded_by_label text not null default 'System (Dropbox import)',
  created_at        timestamptz not null default now()
);

create index if not exists dropbox_import_file_folder_idx on public.dropbox_import_file (dropbox_folder, created_at desc);

alter table public.dropbox_import_file enable row level security;
revoke all on public.dropbox_import_file from public, anon;
revoke truncate, references, trigger on public.dropbox_import_file from authenticated;
grant select, insert, update, delete on public.dropbox_import_file to authenticated;
grant all on public.dropbox_import_file to service_role;

drop policy if exists dropbox_import_file_select on public.dropbox_import_file;
create policy dropbox_import_file_select on public.dropbox_import_file for select to authenticated using (public.can_use_dropbox_import());
drop policy if exists dropbox_import_file_insert on public.dropbox_import_file;
create policy dropbox_import_file_insert on public.dropbox_import_file for insert to authenticated with check (public.can_use_dropbox_import());
drop policy if exists dropbox_import_file_update on public.dropbox_import_file;
create policy dropbox_import_file_update on public.dropbox_import_file for update to authenticated
  using (public.can_use_dropbox_import()) with check (public.can_use_dropbox_import());
drop policy if exists dropbox_import_file_delete on public.dropbox_import_file;
create policy dropbox_import_file_delete on public.dropbox_import_file for delete to authenticated using (public.can_use_dropbox_import());

insert into storage.buckets (id, name, public, file_size_limit)
values ('dropbox-import', 'dropbox-import', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

drop policy if exists "dropbox_import_select" on storage.objects;
create policy "dropbox_import_select" on storage.objects for select to authenticated
  using (bucket_id = 'dropbox-import' and public.can_use_dropbox_import());
drop policy if exists "dropbox_import_insert" on storage.objects;
create policy "dropbox_import_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'dropbox-import' and public.can_use_dropbox_import());
drop policy if exists "dropbox_import_delete" on storage.objects;
create policy "dropbox_import_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'dropbox-import' and public.can_use_dropbox_import());

notify pgrst, 'reload schema';
