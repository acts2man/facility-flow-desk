-- Rollback for 20261213063000_admin_certificate_files.sql. Apply by hand (owner); it is not in supabase/migrations on purpose.
--
-- Removes the two storage policies, the admin_cert_file table (EVERY file-history row in it is DELETED) and its two trigger
-- functions. Take a CSV/SQL export of admin_cert_file first if any real file has been uploaded.
--
-- THE BUCKET IS NOT REMOVED HERE. Supabase refuses direct SQL removal of storage rows (storage.protect_delete), and the
-- uploaded bytes should not vanish as a side effect of a schema rollback. After this file has run, no browser role has
-- any policy on the bucket, so its files are unreachable to every signed-in login (it stays private; only the service
-- key can read it). To remove it completely, empty and remove the bucket "admin-certificate-files" in the Supabase
-- dashboard (Storage), after exporting anything that must be kept.
--
-- Not touched: admin_certificate (certificate_file_url included), the other six admin_cert_* tables, is_admin_cert_access(),
-- the care-home-files bucket, and every other table, policy and bucket.
drop policy if exists "admin_certificate_files_insert" on storage.objects;
drop policy if exists "admin_certificate_files_select" on storage.objects;
drop table if exists public.admin_cert_file;
drop function if exists public.admin_cert_file_replace_only();
drop function if exists public.admin_cert_file_stamp();
notify pgrst, 'reload schema';
