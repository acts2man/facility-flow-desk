-- Rollback for 20261203150000_overseer_resident_document_readonly.sql. Not a migration (kept outside supabase/migrations on purpose).
-- Drops the four B2 policies on public.resident_document. After this an overseer is back to what PR B alone gives her (including the retag gap).
drop policy if exists resident_document_overseer_visible_types on public.resident_document;
drop policy if exists resident_document_overseer_no_insert on public.resident_document;
drop policy if exists resident_document_overseer_no_update on public.resident_document;
drop policy if exists resident_document_overseer_no_delete on public.resident_document;
