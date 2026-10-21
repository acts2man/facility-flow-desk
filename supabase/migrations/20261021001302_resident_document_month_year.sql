-- Resident documents: "Document Month/Year".
--
--   * resident_document.document_month_year   nullable date, always the first
--                                             of a month (e.g. 2026-10-01).
--
-- The Compliance tab's Documents card (src/components/compliance/
-- DocumentsSection.jsx) requires it on every new non-PIN upload and lets any
-- row except PIN-locked ach_cc_form be edited (type + month/year). Existing
-- rows stay NULL on purpose: no backfill, and NULL is always allowed.
--
-- Access is unchanged: resident_document's RLS policy is still
-- authenticated_all, so whoever can delete a row (any signed-in user) can also
-- set this column. PIN-locked rows stay behind guard_pin_locked_resident_document.

alter table public.resident_document
  add column if not exists document_month_year date;

alter table public.resident_document
  drop constraint if exists resident_document_month_year_first_of_month_check;

alter table public.resident_document
  add constraint resident_document_month_year_first_of_month_check
  check (document_month_year is null or extract(day from document_month_year) = 1);

comment on column public.resident_document.document_month_year is
  'Month/year the document covers, stored as the first of that month. NULL = not set (older documents).';

notify pgrst, 'reload schema';
