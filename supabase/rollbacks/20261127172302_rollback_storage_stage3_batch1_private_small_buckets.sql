-- Rollback for 20261127172302_storage_stage3_batch1_private_small_buckets.sql: make the four buckets public again and put
-- the signed-out read policy on kb-images back exactly as it was (role public, select, bucket_id = 'kb-images').
-- Run by hand by the owner; never placed in supabase/migrations, so a merge never applies it.
update storage.buckets
   set public = true
 where id in ('ivr-audio', 'facility-images', 'kb-images', 'user-profile-photos')
   and not public;

drop policy if exists kb_images_authenticated_read on storage.objects;
drop policy if exists kb_images_public_read on storage.objects;
create policy kb_images_public_read on storage.objects
  for select to public
  using (bucket_id = 'kb-images');
