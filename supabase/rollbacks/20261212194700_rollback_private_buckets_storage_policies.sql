-- Rollback for 20261212194700_private_buckets_storage_policies.sql. Run by hand by the owner; never placed in supabase/migrations,
-- so a merge never applies it. Restores exactly the policies read from live on 2026-12-12: app_buckets_all over its original ten buckets
-- (any signed-in login) and comm_attachments_auth_all (any signed-in login) for communication-attachments. No file, bucket or row changes.
-- If a PR B flip migration has already been applied, roll THAT back first (make the bucket public again), then this one.
-- Order with 20261212190400_staff_files_lock: roll THIS file back FIRST. The functions dropped below call can_use_staff_files() /
-- is_staff_file_object() (a SQL function body is not a tracked dependency), so rolling the lock back first would leave the policies here
-- erroring on every care-home-files request. This file does not touch the lock's policies or functions, and rolling it back leaves the lock in force.

alter policy app_buckets_all on storage.objects
  using (bucket_id = any (array['resident-documents','care-home-files','discharge-paperwork','care-home-activity','resident-photos','resident-consent','facility-images','facility-documents','ivr-audio','call-recordings']))
  with check (bucket_id = any (array['resident-documents','care-home-files','discharge-paperwork','care-home-activity','resident-photos','resident-consent','facility-images','facility-documents','ivr-audio','call-recordings']));

drop policy if exists comm_attachments_auth_all on storage.objects;
create policy comm_attachments_auth_all on storage.objects for all to authenticated
  using (bucket_id = 'communication-attachments')
  with check (bucket_id = 'communication-attachments');

do $$
declare b text; c text;
begin
  foreach b in array array['resident_photos','discharge_paperwork','comm_attachments','care_home_files'] loop
    foreach c in array array['select','insert','update','delete'] loop
      execute format('drop policy if exists %I on storage.objects', 'private_buckets_' || b || '_' || c);
    end loop;
  end loop;
end $$;

-- Section 5 of the migration: put overseer_can_read_object back to the 2026-12-12 live definition (care-home-files = false), then drop the helper.
create or replace function public.overseer_can_read_object(p_bucket text, p_name text)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select case
    when p_bucket = 'resident-documents' then
      public.overseer_can_access_resident(split_part(p_name, '/', 1))
      and exists (select 1 from public.resident_document d
                  where d.resident_id::text = split_part(p_name, '/', 1)
                    and d.document_type = any (public.overseer_visible_doc_types())
                    and public.overseer_url_decode(split_part(split_part(d.file_url, '/resident-documents/', 2), '?', 1)) = p_name)
    when p_bucket = 'resident-photos' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'discharge-paperwork' then false
    when p_bucket = 'care-home-files' then false
    when p_bucket = 'task-attachments' then true
    else true end
$$;
drop function if exists public.overseer_can_read_task_file(text);
drop function if exists public.overseer_care_home_file_ref_name(text);
drop index if exists public.task_attachments_nonempty_idx;
drop index if exists public.task_comment_attachments_nonempty_idx;

drop function if exists public.storage_can_change_care_home_file(text);
drop function if exists public.storage_can_add_care_home_file(text);
drop function if exists public.storage_can_read_care_home_file(text);
drop function if exists public.storage_is_staff_document(text);
drop function if exists public.storage_can_use_communications();
drop function if exists public.storage_can_write_resident_photos();
drop function if exists public.storage_can_read_resident_photos();
drop function if exists public.storage_is_active_login();

notify pgrst, 'reload schema';
