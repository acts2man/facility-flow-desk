-- Rollback for 20261128134355_storage_stage3_batch4_private_discharge_paperwork.sql: make discharge-paperwork public again.
-- Run by hand by the owner; never placed in supabase/migrations, so a merge never applies it. Old public links work again at once.
-- No file or row was changed by the migration, so nothing else needs undoing.
update storage.buckets
   set public = true
 where id in ('discharge-paperwork')
   and not public;
