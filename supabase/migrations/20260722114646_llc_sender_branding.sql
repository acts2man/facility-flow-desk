-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE llc_sender
  ADD COLUMN IF NOT EXISTS brand_color text NOT NULL DEFAULT '#134C3F',
  ADD COLUMN IF NOT EXISTS brand_button text NOT NULL DEFAULT '#1F6F5C',
  ADD COLUMN IF NOT EXISTS brand_font text NOT NULL DEFAULT 'Georgia, serif';
COMMENT ON COLUMN llc_sender.brand_color IS 'Header band colour. Must be visually distinct per LLC so emails do not look related.';
COMMENT ON COLUMN llc_sender.brand_font IS 'Email-safe font stack for the LLC name. Web fonts do not load in most mail clients.';
