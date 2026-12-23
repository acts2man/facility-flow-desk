-- Rollback for 20261215235547_private_bucket_resident_photos.sql: make resident-photos public again (old links work again at once).
-- Run by hand by the owner; never placed in supabase/migrations. No file or row was changed by the migration.
update storage.buckets
   set public = true
 where id = 'resident-photos'
   and not public;
