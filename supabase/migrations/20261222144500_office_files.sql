-- Office Files: one private place for office-wide documents that belong to no care home and no single person
-- (the old Trello office boards: team lead packets, bed lease records, referral lists, SOP attachments).
--
-- WHO CAN READ AND WRITE: an active login whose role is accounting_manager, office_manager, executive_director or
-- app_manager (public.can_use_office_files(); client twin OFFICE_FILE_ROLES in src/lib/permissions.js, compared by
-- officeFiles.test.js). Everyone else, and anon, gets zero rows and a refused insert (42501).
-- HOW IT WAS TESTED: see supabase/tests/office_files/ (rolled-back, real roles).
-- Secure by default (CLAUDE.md 0B): row security on, anon/PUBLIC revoked, TRUNCATE/REFERENCES/TRIGGER revoked, one
-- policy per command, no delete policy and no delete grant, private bucket, objects readable only through the gate.

create or replace function public.can_use_office_files()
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
      and public.normalize_role(fa.assigned_role) = any (array[
        'accounting_manager', 'office_manager', 'executive_director', 'app_manager'
      ])
  );
$$;

revoke all on function public.can_use_office_files() from public, anon;
grant execute on function public.can_use_office_files() to authenticated, service_role;

create table if not exists public.office_file (
  id                uuid primary key default gen_random_uuid(),
  title             text not null check (length(btrim(title)) > 0),
  category          text not null default 'General',
  source            text,
  source_list       text,
  file_name         text not null,
  storage_bucket    text not null default 'office-files' check (storage_bucket = 'office-files'),
  storage_path      text not null unique,
  mime_type         text,
  file_size_bytes   bigint check (file_size_bytes is null or file_size_bytes >= 0),
  notes             text,
  uploaded_by_email text,
  created_at        timestamptz not null default now()
);

create index if not exists office_file_category_idx on public.office_file (category, created_at desc);

alter table public.office_file enable row level security;
revoke all on public.office_file from public, anon;
revoke truncate, references, trigger, delete on public.office_file from authenticated;
grant select, insert, update on public.office_file to authenticated;
grant all on public.office_file to service_role;

drop policy if exists office_file_select on public.office_file;
create policy office_file_select on public.office_file for select to authenticated using (public.can_use_office_files());
drop policy if exists office_file_insert on public.office_file;
create policy office_file_insert on public.office_file for insert to authenticated with check (public.can_use_office_files());
drop policy if exists office_file_update on public.office_file;
create policy office_file_update on public.office_file for update to authenticated
  using (public.can_use_office_files()) with check (public.can_use_office_files());

insert into storage.buckets (id, name, public, file_size_limit)
values ('office-files', 'office-files', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

drop policy if exists "office_files_select" on storage.objects;
create policy "office_files_select" on storage.objects for select to authenticated
  using (bucket_id = 'office-files' and public.can_use_office_files());
drop policy if exists "office_files_insert" on storage.objects;
create policy "office_files_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'office-files' and public.can_use_office_files());

notify pgrst, 'reload schema';
