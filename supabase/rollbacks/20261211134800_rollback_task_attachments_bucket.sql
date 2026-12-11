-- Rollback of 20261211134800_task_attachments_bucket.sql (not a migration: it lives outside supabase/migrations on purpose).
-- Restores the two overseer lock functions to the bodies live had before the migration (md5 read 2026-12-11), and drops the two policies
-- and the five helper functions. FILES ALREADY UPLOADED to the bucket are NOT removed, and the bucket row stays: Supabase refuses a direct
-- delete from storage.buckets ("use the Storage API"). With no policy the bucket is unreachable for every signed-in login, so any task
-- attachment saved there after the migration would no longer open. Empty and delete it from the dashboard only if no file was uploaded.
-- ORDER: roll the CODE back first (or leave it: with the bucket unreachable it falls back to care-home-files only when the bucket is MISSING,
-- not when it is merely locked, so an uploader would see an error instead). Prefer rolling the code back first.

drop policy if exists task_attachments_insert on storage.objects;
drop policy if exists task_attachments_select on storage.objects;

create or replace function public.overseer_can_read_object(p_bucket text, p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_bucket = 'resident-documents' then
      public.overseer_can_access_resident(split_part(p_name, '/', 1))
      and exists (select 1 from public.resident_document d
                  where d.resident_id::text = split_part(p_name, '/', 1)
                    and d.document_type = any (public.overseer_visible_doc_types())
                    and public.overseer_url_decode(split_part(split_part(d.file_url, '/resident-documents/', 2), '?', 1)) = p_name)
    when p_bucket = 'resident-photos' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'discharge-paperwork' then false
    when p_bucket = 'care-home-files' then false   -- staff documents live here (owner decision 2026-12-02, Option 1): an overseer cannot list or read this bucket
    else true end
$$;

create or replace function public.overseer_can_add_object(p_bucket text, p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_bucket = 'resident-documents' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'walkthrough-photos' then true
    else false end
$$;

revoke all on function public.overseer_can_read_object(text,text) from public, anon;
grant execute on function public.overseer_can_read_object(text,text) to authenticated, service_role;
revoke all on function public.overseer_can_add_object(text,text) from public, anon;
grant execute on function public.overseer_can_add_object(text,text) to authenticated, service_role;

drop function if exists public.task_attachment_can_add(text);
drop function if exists public.task_attachment_can_read(text);
drop function if exists public.task_attachment_referenced_visible(text);
drop function if exists public.task_attachment_task_visible(text);
drop function if exists public.task_attachment_folder_uuid(text);

notify pgrst, 'reload schema';
