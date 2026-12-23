-- Cheema packets and Social Security Card scans: lock the stored FILE, not only the screen.
--
-- Before this migration the one PIN was a screen rule for these two types. The file sits in the
-- private bucket `resident-documents`, whose only policy (`app_buckets_all`) lets ANY signed-in login
-- list, download, overwrite or delete every object, so the PIN could be skipped with one API call.
--
-- Owner rule (no document may ever be lost) decides the shape: NOTHING IS MOVED, COPIED OR DELETED.
-- Each file stays exactly where it is. What changes:
--
--   1. public.resident_locked_object - the list of locked objects (bucket + object name). Filled now
--      from the existing cheema_packet / social_security_card rows, and from then on by a trigger
--      whenever such a row is added or its file changes. Rows are never removed by any client path:
--      deleting or retyping the document row leaves its file locked (it fails closed).
--   2. A RESTRICTIVE policy on storage.objects (authenticated, every command): an object in
--      that list can no longer be read, signed, overwritten or deleted by a browser. Every other
--      object in every bucket is untouched (the policy is true for anything not on the list).
--   3. The edge function sensitive-doc-access opens these two types after the server-side PIN check
--      (verify_sensitive_doc_pin -> can_open_pin_locked_doc, already type-aware) and hands back a
--      60-second signed link made with the service role. Who may open them is unchanged.
--   4. A guard on resident_document: a direct signed-in write may not retype a Cheema / SS Card row
--      to another type or repoint its file (that would hide the lock badge and the PIN on screen).
--      Adding one, and deleting one, work as before.
--
-- Service role, postgres and SECURITY DEFINER functions are unaffected (BYPASSRLS / owner).
-- Readers: is_locked_resident_object() is callable by authenticated because the storage policy
-- calls it as the caller; it returns one yes/no for an object name and reveals nothing else.
-- anon has no storage policy on resident-documents (app_buckets_all is TO authenticated).

create table if not exists public.resident_locked_object (
  bucket_id   text        not null,
  object_name text        not null,
  document_id uuid,
  locked_at   timestamptz not null default now(),
  primary key (bucket_id, object_name)
);
alter table public.resident_locked_object enable row level security;
revoke all on table public.resident_locked_object from public, anon, authenticated;
comment on table public.resident_locked_object is
  'Objects whose file holds an SSN (Cheema packet, Social Security Card). A restrictive storage policy refuses them to every browser; they open only through the sensitive-doc-access edge function after the PIN. Never delete rows here.';

-- The SSN-document types. Same list as SENSITIVE_DOC_TYPES (src/lib/sensitiveDocTypes.js) and
-- SSN_DOC_TYPES in supabase/functions/sensitive-doc-access/index.ts.
create or replace function public.ssn_document_types()
returns text[]
language sql
immutable
set search_path = public, pg_temp
as $$ select array['cheema_packet', 'social_security_card']::text[] $$;
revoke all on function public.ssn_document_types() from public, anon;
grant execute on function public.ssn_document_types() to authenticated, service_role;

-- Object name inside `resident-documents` for a stored link of THIS project, else null.
-- Accepts .../storage/v1/object/{public|sign|authenticated}/resident-documents/<name>[?query].
create or replace function public.resident_document_object_name(p_file_url text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select nullif(
    regexp_replace(
      substring(split_part(coalesce(p_file_url, ''), '?', 1)
                from '/storage/v1/object/(?:public/|sign/|authenticated/)?resident-documents/(.+)$'),
      '%20', ' ', 'g'),
    '')
$$;
revoke all on function public.resident_document_object_name(text) from public, anon;
grant execute on function public.resident_document_object_name(text) to authenticated, service_role;

create or replace function public.is_locked_resident_object(p_bucket text, p_name text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_bucket = 'resident-documents'
     and exists (select 1 from public.resident_locked_object l
                  where l.bucket_id = p_bucket and l.object_name = p_name)
$$;
revoke all on function public.is_locked_resident_object(text, text) from public, anon;
-- The storage policy below runs as the caller (a signed-in login), so it must be able to call it.
-- anon has no storage policy on resident-documents at all, so it needs neither the call nor the lock.
grant execute on function public.is_locked_resident_object(text, text) to authenticated, service_role;

-- Backfill: the rows that exist today. A link into another project's storage (one old Cheema row)
-- adds a name that no object here carries, which locks nothing and is harmless.
insert into public.resident_locked_object (bucket_id, object_name, document_id)
select 'resident-documents', public.resident_document_object_name(d.file_url), d.id
  from public.resident_document d
 where d.document_type = any (public.ssn_document_types())
   and public.resident_document_object_name(d.file_url) is not null
on conflict do nothing;

-- Keep the list current. SECURITY DEFINER so a signed-in insert can write the locked list.
create or replace function public.resident_document_lock_ssn_object()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_name text;
begin
  if new.document_type = any (public.ssn_document_types()) then
    v_name := public.resident_document_object_name(new.file_url);
    if v_name is not null then
      insert into public.resident_locked_object (bucket_id, object_name, document_id)
      values ('resident-documents', v_name, new.id)
      on conflict do nothing;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.resident_document_lock_ssn_object() from public, anon, authenticated;

drop trigger if exists resident_document_lock_ssn_object on public.resident_document;
create trigger resident_document_lock_ssn_object
  after insert or update of document_type, file_url on public.resident_document
  for each row execute function public.resident_document_lock_ssn_object();

-- A direct signed-in write may not take a row OUT of the SSN types or repoint its file.
create or replace function public._guard_ssn_resident_document()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;
  if old.document_type = any (public.ssn_document_types())
     and (new.document_type is distinct from old.document_type
          or new.file_url is distinct from old.file_url
          or new.resident_id is distinct from old.resident_id) then
    raise exception 'A Cheema packet or Social Security Card keeps its type, file and resident. Upload a new document instead.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public._guard_ssn_resident_document() from public, anon, authenticated;

drop trigger if exists guard_ssn_resident_document on public.resident_document;
create trigger guard_ssn_resident_document
  before update on public.resident_document
  for each row execute function public._guard_ssn_resident_document();

-- The lock itself. Restrictive: it is ANDed with every permissive storage policy.
drop policy if exists resident_documents_ssn_object_lock on storage.objects;
create policy resident_documents_ssn_object_lock on storage.objects
  as restrictive
  for all
  to authenticated
  using (bucket_id <> 'resident-documents' or not public.is_locked_resident_object(bucket_id, name))
  with check (bucket_id <> 'resident-documents' or not public.is_locked_resident_object(bucket_id, name));

notify pgrst, 'reload schema';
