-- Rollback for 20261212173500_private_buckets_storage_policies.sql. Run by hand by the owner; never placed in supabase/migrations,
-- so a merge never applies it. Restores exactly the policies read from live on 2026-12-12: app_buckets_all over its original ten buckets
-- (any signed-in login) and comm_attachments_auth_all (any signed-in login) for communication-attachments. No file, bucket or row changes.
-- If a PR B flip migration has already been applied, roll THAT back first (make the bucket public again), then this one.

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

drop function if exists public.storage_can_add_care_home_file(text);
drop function if exists public.storage_can_read_care_home_file(text);
drop function if exists public.storage_is_staff_document(text);
drop function if exists public.storage_can_use_communications();
drop function if exists public.storage_can_write_resident_photos();
drop function if exists public.storage_can_read_resident_photos();
drop function if exists public.storage_is_active_login();

notify pgrst, 'reload schema';
