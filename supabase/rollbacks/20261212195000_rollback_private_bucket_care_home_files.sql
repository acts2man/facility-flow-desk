-- Rollback for 20261212195000_private_bucket_care_home_files.sql: make care-home-files public again (old links work again at once).
-- Run by hand by the owner; never placed in supabase/migrations. No file or row was changed by the migration.
update storage.buckets
   set public = true
 where id = 'care-home-files'
   and not public;
