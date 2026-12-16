-- Rollback for 20261216013000_private_bucket_communication_attachments.sql: make communication-attachments public again (old links work again at once).
-- Run by hand by the owner; never placed in supabase/migrations. No file or row was changed by the migration.
update storage.buckets
   set public = true
 where id = 'communication-attachments'
   and not public;
