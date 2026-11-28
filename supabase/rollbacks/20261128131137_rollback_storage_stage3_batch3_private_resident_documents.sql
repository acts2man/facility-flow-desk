-- Rollback for 20261128131137_storage_stage3_batch3_private_resident_documents.sql: make resident-documents, discharge-paperwork public again.
-- Run by hand by the owner; never placed in supabase/migrations, so a merge never applies it. Old public links work again at once.
-- No file or row was changed by the migration, so nothing else needs undoing.
update storage.buckets
   set public = true
 where id in ('resident-documents', 'discharge-paperwork')
   and not public;

-- ONLY discharge-paperwork (for example if the MasterCare move-in email fails with 'attachment download failed'): run this instead of the statement above.
-- update storage.buckets set public = true where id = 'discharge-paperwork' and not public;
