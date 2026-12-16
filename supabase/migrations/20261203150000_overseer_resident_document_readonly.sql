-- Overseer portal, B2: an Administrator Overseer reads resident documents of the visible types only, and cannot add, change or delete one.
--
-- WHY: PR B's lock keeps an overseer to her own residents' rows, but resident_document also carries a permissive "authenticated_all" policy,
-- so she could still UPDATE the document_type of a hidden-type row of her own resident to a visible type, and the storage read rule
-- (overseer_can_read_object, migration 4) would then let her open the file. A local reproduction (open policy, hidden row retagged to lic_601)
-- changed 1 row and made the file readable. This file closes that, without touching migrations 1 to 4.
--
-- WHAT IT DOES: three RESTRICTIVE policies on public.resident_document, each written TRUE for every login that is not an Administrator Overseer
-- (public.overseer_lock_applies(), from migration 3), so every other role keeps exactly what it has:
--   * SELECT: an overseer sees only rows whose document_type is on her visible list (public.overseer_visible_doc_types(), migration 4).
--     Rows of hidden types, PIN-locked types (ach_cc_form) and rows with no type are invisible to her.
--   * INSERT: refused for an overseer (42501).
--   * UPDATE: refused for an overseer (42501, through WITH CHECK). A hidden-type row is invisible to her, so an UPDATE aimed at it changes 0 rows.
--   * DELETE: refused for an overseer (her DELETE sees 0 rows).
-- NOT TOUCHED: the guard on PIN-locked documents (trigger guard_pin_locked_resident_document and its function), every other table, every storage policy.
-- SCREEN EFFECT: the overseer's Documents tab can no longer upload (it used to insert a resident_document row). The Upload button is hidden by
-- OVERSEER_DOCUMENT_UPLOAD_ENABLED = false in src/lib/overseerDocumentPhase.js. Viewing documents is unchanged.
-- ORDER: apply after PR A and PR B. It calls public.overseer_lock_applies() and public.overseer_visible_doc_types(), which PR B creates.
-- ROLLBACK: supabase/rollbacks/20261203150000_rollback_overseer_resident_document_readonly.sql
-- PROOF: supabase/tests/overseer_portal/08a_b2_before.sql + 08b_b2_after.sql (rolled back, real roles).

drop policy if exists resident_document_overseer_visible_types on public.resident_document;
create policy resident_document_overseer_visible_types on public.resident_document as restrictive for select to authenticated
  using (not (select public.overseer_lock_applies()) or document_type = any (public.overseer_visible_doc_types()));

drop policy if exists resident_document_overseer_no_insert on public.resident_document;
create policy resident_document_overseer_no_insert on public.resident_document as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()));

drop policy if exists resident_document_overseer_no_update on public.resident_document;
create policy resident_document_overseer_no_update on public.resident_document as restrictive for update to authenticated
  using (true)
  with check (not (select public.overseer_lock_applies()));

drop policy if exists resident_document_overseer_no_delete on public.resident_document;
create policy resident_document_overseer_no_delete on public.resident_document as restrictive for delete to authenticated
  using (not (select public.overseer_lock_applies()));

notify pgrst, 'reload schema';
