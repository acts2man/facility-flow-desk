-- ROLLBACK for supabase/migrations/20261212163000_staff_files_lock.sql. Emergency undo; not applied.
--
-- This file lives in supabase/rollbacks/, NOT supabase/migrations/, on purpose (the production applier runs every pending
-- file in supabase/migrations on merge). To use it: copy it to supabase/migrations/ under a version LATER than max(version)
-- in the live ledger (CLAUDE.md section 0A rules 1 and 3), merge, and verify.
--
-- RESTORES: staff documents open to every signed-in login again (care_home_file authenticated_all alone decides, and the
-- storage policy app_buckets_all alone decides for the bucket). The overseer locks are not touched by the migration or by
-- this file.
--
-- Policies first, then the functions they call (a function cannot be dropped while a policy uses it).

drop policy if exists care_home_files_staff_folder_lock on storage.objects;
drop policy if exists care_home_file_staff_lock on public.care_home_file;

drop function if exists public.is_staff_file_object(text);
drop function if exists public.can_use_staff_files();
drop function if exists public.staff_files_role_allowed(text, text, jsonb);

notify pgrst, 'reload schema';
