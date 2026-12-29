-- Rollback for 20261227090000: back to "an overseer inserts only pcs_form".
drop policy if exists resident_document_overseer_insert_pcs_only on public.resident_document;
create policy resident_document_overseer_insert_pcs_only on public.resident_document as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()) or document_type = 'pcs_form');
notify pgrst, 'reload schema';
