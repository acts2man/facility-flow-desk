-- Overseer portal: the Administrator Overseer uses the staff PCP & Transportation tab (owner decision 2026-12-04).
-- Two database gaps stopped that tab from working for her. This file closes exactly those two, for her own residents only.
--
-- 1) DELETE A RIDE. public.resident_transportation had overseer INSERT / UPDATE / SELECT policies but no DELETE one, so the
--    staff tab's delete button was refused for her. New PERMISSIVE policy resident_transportation_overseer_delete: an overseer
--    deletes only rides of a resident she may access (public.overseer_can_access_resident, the same test as her insert / update
--    policies; the restrictive resident_transportation_overseer_home_lock still ANDs on top). Every guard that refuses ALL clients is untouched:
--    the paid-ride and PNI triggers (tg_transport_ride_paid_price_lock, _payout_guard, _zz_paid_charge_lock, transport_ride_pni_sync)
--    still stop a delete of a paid ride, and the PNI charge of a back-billed ride is still removed by the existing trigger.
--    Write-in drivers need no grant: transport_find_or_create_vendor() and the ride triggers are SECURITY DEFINER (read from live).
--
-- 2) PCS FORM UPLOAD. The staff tab attaches a PCS form to a ride and mirrors it into resident_document as type 'pcs_form'.
--    The restrictive policy resident_document_overseer_no_insert refused EVERY overseer insert. It is replaced by
--    resident_document_overseer_insert_pcs_only: an overseer may insert a resident_document row ONLY with document_type = 'pcs_form'.
--    Her own residents only comes from the restrictive resident_document_overseer_home_lock (ALL commands), which is untouched.
--    The storage side already allows her to ADD a file under her own residents' folder of the private resident-documents bucket
--    (overseer_can_add_object); not changed. UPDATE and DELETE of documents stay refused for her. 'pcs_form' is already on her
--    visible list (overseer_visible_doc_types), so the row she inserts is readable by her.
--
-- NOT TOUCHED: every other policy, view, function, grant and trigger. Nobody but an overseer gains anything: the delete policy tests
-- overseer_can_access_resident (false for everyone else) and the document change only relaxes a policy that applied to overseers only.
-- ROLLBACK: supabase/rollbacks/20261204013000_rollback_overseer_ride_delete_and_pcs_upload.sql

drop policy if exists resident_transportation_overseer_delete on public.resident_transportation;
create policy resident_transportation_overseer_delete on public.resident_transportation
  as permissive for delete to authenticated
  using (public.overseer_can_access_resident(resident_id::text));

drop policy if exists resident_document_overseer_no_insert on public.resident_document;
drop policy if exists resident_document_overseer_insert_pcs_only on public.resident_document;
create policy resident_document_overseer_insert_pcs_only on public.resident_document as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()) or document_type = 'pcs_form');

notify pgrst, 'reload schema';
