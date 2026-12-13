-- Rollback for 20261213164000_admin_cert_docs_and_checklist.sql. Apply by hand (owner); it is not in supabase/migrations on purpose.
--
-- Puts admin_cert_file back exactly as 20261213063000_admin_certificate_files.sql made it (policies, both trigger functions, the
-- one-current-file index, no kind / note / removed_* columns) and removes admin_cert_packet_template.
--
-- IT STOPS (nothing is changed) while any admin_cert_file row is not a plain certificate file: a row of another kind, or a
-- removed row. The old table cannot hold them (one current file per certificate; no removal columns), and dropping the columns
-- would silently lose which documents were removed and why. Export those rows first (kind, note, removed_at, removed_by,
-- removed_reason, storage_path), then decide what to do with them. The stored objects are never touched by this file.
-- admin_cert_packet_template is dropped with every edit made to the checklist in it (labels, order, added items, hidden flags);
-- the ticks in admin_cert_packet_item are not touched, but the screens would go back to the list hard coded in the app.
-- Not touched: the bucket, every storage.objects policy, admin_cert_packet_item, admin_certificate, is_admin_cert_access(),
-- is_exec_projects_access() and every other table.
do $guard$
begin
  if exists (select 1 from public.admin_cert_file where kind <> 'certificate' or removed_at is not null) then
    raise exception 'admin_cert_file holds a document that is not a plain certificate file (another kind, or a removed one). Export those rows first; nothing was changed.';
  end if;
end
$guard$;

drop table if exists public.admin_cert_packet_template;
drop function if exists public.admin_cert_packet_template_stamp();

-- policies back to the original text (before the removal columns are dropped, because the read policy names removed_at)
alter policy admin_cert_file_select on public.admin_cert_file
  using ((select public.is_admin_cert_access()));
alter policy admin_cert_file_update on public.admin_cert_file
  using ((select public.is_admin_cert_access())) with check ((select public.is_admin_cert_access()));
revoke update (removed_reason) on public.admin_cert_file from authenticated;

drop index if exists public.admin_cert_file_one_current_certificate;
create unique index admin_cert_file_one_current_per_certificate on public.admin_cert_file (certificate_id) where is_current;

alter table public.admin_cert_file
  drop constraint if exists admin_cert_file_removed_together,
  drop constraint if exists admin_cert_file_note_check,
  drop constraint if exists admin_cert_file_kind_check;
alter table public.admin_cert_file
  drop column if exists removed_reason,
  drop column if exists removed_by,
  drop column if exists removed_at,
  drop column if exists note,
  drop column if exists kind;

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
notify pgrst, 'reload schema';
