-- ROLLBACK for supabase/migrations/20261212121000_sensitive_doc_move_prerequisites.sql. Emergency undo; not applied.
--
-- This file lives in supabase/rollbacks/, NOT supabase/migrations/, on purpose (the production applier runs every pending
-- file in supabase/migrations on merge). To use it: copy it to supabase/migrations/ under a version LATER than max(version)
-- in the live ledger (CLAUDE.md section 0A rules 1 and 3), merge, and verify.
--
-- RESTORES: the resident-sensitive-documents size cap to 10 MB (10485760). Any file already in that bucket larger than 10 MB
-- stays where it is and stays readable; only NEW uploads over 10 MB are refused again.
--
-- DELIBERATELY NOT DONE: the backup table is NOT dropped. Once a move has started it holds the only record of the old
-- links, and dropping it would destroy the way back. If it is truly empty and unwanted, drop it by hand after checking:
--   select count(*) from public.resident_document_file_url_backup;   -- must be 0
--   drop table public.resident_document_file_url_backup;

update storage.buckets
   set file_size_limit = 10485760
 where id = 'resident-sensitive-documents'
   and file_size_limit = 26214400;

notify pgrst, 'reload schema';
