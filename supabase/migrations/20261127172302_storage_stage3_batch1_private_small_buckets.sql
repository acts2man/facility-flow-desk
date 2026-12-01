-- Storage stage 3, batch 1: make four small public buckets private.
--
-- WHAT. ivr-audio, facility-images, kb-images and user-profile-photos are public buckets: anyone holding a file's URL can
-- open it with no login. This makes them private. A file then opens only through a signed link, which the app now asks
-- for on screen (src/lib/storageUrls.js SIGN_ON_READ_BUCKETS, same pull request) and which needs a signed-in login.
--
-- LIVE FACTS (read 2026-11-27): files 0 / 2 / 5 / 34. Stored public links: facility.image_url 1 (facility-images),
-- kb_article.body_markdown 2 articles (both link a PDF in kb-images), user_profile.profile_photo_url 13. All 16 point at
-- a file that exists, on this project. ivr-audio has no file, no stored link and no screen that shows one. The
-- Telnyx dashboard itself was not checked.
--
-- WHO CAN READ / WRITE AFTER.
--   ivr-audio, facility-images ....... unchanged: policy app_buckets_all (any signed-in login reads and writes).
--   user-profile-photos .............. unchanged: profile_photos_* (any signed-in login reads and writes).
--   kb-images ........................ READ was open to everyone, signed-out included (kb_images_public_read, role
--                                      public). That policy would still let a signed-out caller list the bucket and ask
--                                      for signed links, so making the bucket private alone would not close it. It is
--                                      replaced by kb_images_authenticated_read (signed-in logins only). WRITE is
--                                      unchanged: kb_images_leadership_* (executives and home directors).
--   Net effect: a signed-out caller loses all read access to the four buckets; no signed-in login loses anything.
--   Tightening who INSIDE the company may read or write these (the any-signed-in-login policies) is a later stage.
--
-- WHAT THIS DOES NOT DO. No file is moved or deleted, no stored link is rewritten (the app signs the old links on read),
-- and no other bucket or policy is touched.
--
-- ORDER OF DEPLOY. Merge this ONLY after the code pull request (the one that signs these links on screen) is live on the
-- site and its step A has passed. Signing also works while a bucket is still public, so the code can go first; this
-- migration must not. A browser tab opened before that code was published keeps the old code, and shows these images as
-- broken after this runs, until it is reloaded.
--
-- Rollback: supabase/rollbacks/20261127172302_rollback_storage_stage3_batch1_private_small_buckets.sql

do $$
declare v_files bigint;
begin
  select count(*) into v_files from storage.objects
   where bucket_id in ('ivr-audio', 'facility-images', 'kb-images', 'user-profile-photos');
  raise notice 'storage stage 3 batch 1: % file(s) in the four buckets; their public links stop working', v_files;
end $$;

update storage.buckets
   set public = false
 where id in ('ivr-audio', 'facility-images', 'kb-images', 'user-profile-photos')
   and public;

-- kb-images: read for signed-in logins only (was: everyone).
drop policy if exists kb_images_public_read on storage.objects;
drop policy if exists kb_images_authenticated_read on storage.objects;
create policy kb_images_authenticated_read on storage.objects
  for select to authenticated
  using (bucket_id = 'kb-images');
