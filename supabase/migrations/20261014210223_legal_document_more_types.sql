-- ─────────────────────────────────────────────────────────────────────────────
-- Lawsuits → Documents: more document types (papers from the Sacramento
-- Superior Court website).
--
-- WHAT: drops and re-adds legal_document_document_type_check with 17 values:
-- the original 7 (unchanged, none renamed or removed) plus 10 new ones.
-- Nothing else changes: no table, column, policy, grant, bucket or function.
--
-- Client twin: DOCUMENT_TYPES in src/lib/legalCases.js;
-- src/lib/__tests__/legalDocumentTypes.test.js fails if the lists differ.
--
-- Existing rows: every current value is still allowed, so the re-added CHECK
-- validates them all (live had 0 legal_document rows when this was written).
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.legal_document
  drop constraint if exists legal_document_document_type_check;

alter table public.legal_document
  add constraint legal_document_document_type_check check (document_type in (
    -- original 7
    'complaint_summons', 'discovery', 'attorney_invoice', 'settlement_agreement',
    'correspondence', 'court_order', 'other',
    -- added 2026-10-14
    'answer', 'cross_complaint', 'proof_of_service', 'default_judgment_papers',
    'motion_brief_declaration', 'case_management', 'tentative_ruling',
    'minute_order', 'substitution_of_attorney', 'notice'
  ));
