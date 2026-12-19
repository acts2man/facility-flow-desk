-- Rollback for 20261213161200_admin_cert_file_kinds_and_remove.sql. Apply by hand (owner); it is not in supabase/migrations
-- on purpose.
--
-- It REFUSES to run while any document of a kind other than 'certificate' exists, or any document is removed: going back
-- would turn those rows into certificate files (several "current" ones per certificate, or a removed file shown again).
-- Export admin_cert_file first and decide what each such row should become; nothing here guesses.
--
-- With no such row, it puts back exactly what 20261213063000 created: the read policy, the two trigger function bodies,
-- the "one current file per certificate" index and check, and it takes off the remove function and the five new columns.
-- No stored object is touched.
do $guard$
begin
  if exists (select 1 from public.admin_cert_file where kind <> 'certificate' or removed_at is not null) then
    raise exception 'Not rolled back: admin_cert_file holds documents of other kinds or removed documents. Export the table and decide what they become first.';
  end if;
end
$guard$;

alter policy admin_cert_file_select on public.admin_cert_file
  using ((select public.is_admin_cert_access()));

drop function if exists public.admin_cert_file_remove(uuid, text);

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

drop index public.admin_cert_file_one_current_per_certificate;
create unique index admin_cert_file_one_current_per_certificate on public.admin_cert_file (certificate_id) where is_current;

alter table public.admin_cert_file drop constraint admin_cert_file_current_or_replaced;
alter table public.admin_cert_file drop constraint admin_cert_file_removed_together;
alter table public.admin_cert_file drop constraint admin_cert_file_removed_reason_check;
alter table public.admin_cert_file drop constraint admin_cert_file_note_check;
alter table public.admin_cert_file drop constraint admin_cert_file_kind_check;
alter table public.admin_cert_file
  drop column removed_reason,
  drop column removed_by,
  drop column removed_at,
  drop column note,
  drop column kind;
alter table public.admin_cert_file add constraint admin_cert_file_current_or_replaced check (is_current = (replaced_at is null));

notify pgrst, 'reload schema';
