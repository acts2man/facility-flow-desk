-- Rollback for 20261128131237_storage_stage3_batch2_private_billing_documents.sql: make billing-documents public again.
-- Run by hand by the owner; never placed in supabase/migrations, so a merge never applies it. Old public links work again at once.
-- No file or row was changed by the migration, so nothing else needs undoing.
-- ALSO revert the one-line ENFORCED_READ_GATES change in src/lib/storageReadAccess.js (or the four non-finance logins stay hidden the links).
update storage.buckets
   set public = true
 where id in ('billing-documents')
   and not public;
