-- Overseer Compliance / Documents tabs: let an overseer add every document type she is allowed to see.
-- Found while tracing the screens against the role policies (2026-12-27): the restrictive INSERT policy
-- resident_document_overseer_insert_pcs_only (20261204013000) allowed an overseer to insert ONLY document_type 'pcs_form',
-- so the Compliance tab's LIC 602 / 603 / 625 uploads and the Documents tab's other types were refused.
-- Now: an overseer may insert a resident_document row whose type is on her own visible list, overseer_visible_doc_types()
-- (the list her SELECT policy already uses, mirrored by OVERSEER_UPLOAD_DOC_TYPES in src/lib/overseerDocumentRules.js).
-- Types she cannot see (SSN card, ACH, payee, rate letters, Cheema ...) stay refused. Her home lock, no-update and
-- no-delete policies are untouched. Nobody but an overseer is affected: the check passes at once for everyone else.
-- ROLLBACK: supabase/rollbacks/20261227090000_rollback_overseer_document_upload_types.sql
drop policy if exists resident_document_overseer_insert_pcs_only on public.resident_document;
create policy resident_document_overseer_insert_pcs_only on public.resident_document as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()) or document_type = any (public.overseer_visible_doc_types()));
notify pgrst, 'reload schema';
