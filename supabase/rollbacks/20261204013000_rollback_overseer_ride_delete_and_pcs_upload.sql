-- Rollback for 20261204013000_overseer_ride_delete_and_pcs_upload.sql: restores "an overseer inserts no document" and removes her ride delete.
drop policy if exists resident_transportation_overseer_delete on public.resident_transportation;
drop policy if exists resident_document_overseer_insert_pcs_only on public.resident_document;
drop policy if exists resident_document_overseer_no_insert on public.resident_document;
create policy resident_document_overseer_no_insert on public.resident_document as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()));
notify pgrst, 'reload schema';
