-- Rollback for 20261126015200_storage_stage1_private_empty_buckets.sql: make the three buckets public again.
-- Run by hand by the owner; never placed in supabase/migrations, so a merge never applies it.
update storage.buckets
   set public = true
 where id in ('call-recordings', 'resident-consent', 'care-home-activity')
   and not public;
