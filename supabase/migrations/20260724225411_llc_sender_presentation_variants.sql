-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.llc_sender ADD COLUMN IF NOT EXISTS doc_noun text NOT NULL DEFAULT 'Timesheet';
ALTER TABLE public.llc_sender ADD COLUMN IF NOT EXISTS portal_variant text NOT NULL DEFAULT 'classic';
ALTER TABLE public.llc_sender ADD COLUMN IF NOT EXISTS email_variant text NOT NULL DEFAULT 'classic';
ALTER TABLE public.llc_sender ADD COLUMN IF NOT EXISTS email_copy jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.llc_sender.doc_noun IS
  'What this LLC calls the document (Service Log, Work Summary Report, ...). Used in subjects, headings and button labels.';
COMMENT ON COLUMN public.llc_sender.portal_variant IS
  'Structural layout of that LLC''s portal page. Each LLC is a separate deployment; this records which archetype it uses.';
COMMENT ON COLUMN public.llc_sender.email_variant IS
  'Structural template for outbound caregiver email. Drives layout in issue-timesheet-links and the receipt in timesheet-portal.';
COMMENT ON COLUMN public.llc_sender.email_copy IS
  'Per-LLC caregiver-facing copy. Keys: subject_link, subject_receipt, greeting, intro, button, late_label, absent_label, footer, receipt_intro. {first} and {date} are substituted at send time.';
