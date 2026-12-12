-- Rollback for 20261212194800_private_bucket_discharge_paperwork.sql: make discharge-paperwork public again (old links work again at once).
-- Run by hand by the owner; never placed in supabase/migrations, so a merge never applies it. No file or row was changed by the migration.
update storage.buckets
   set public = true
 where id = 'discharge-paperwork'
   and not public;
