-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Additive, nullable actor-identity columns. No existing rows rewritten.

ALTER TABLE billing_audit_log
  ADD COLUMN IF NOT EXISTS performed_by_email text,
  ADD COLUMN IF NOT EXISTS performed_by_id    uuid;

ALTER TABLE invoice_delivery_log
  ADD COLUMN IF NOT EXISTS sent_by_email  text,
  ADD COLUMN IF NOT EXISTS sent_by_id     uuid,
  ADD COLUMN IF NOT EXISTS caller_source  text;

COMMENT ON COLUMN billing_audit_log.performed_by_email IS 'Authenticated user email at time of write. performed_by (display name) retained for historical rows.';
COMMENT ON COLUMN invoice_delivery_log.sent_by_email IS 'Authenticated user who triggered the send. NULL for system_cron or unresolved callers.';
COMMENT ON COLUMN invoice_delivery_log.caller_source IS 'user | system_cron | unresolved | none';

NOTIFY pgrst, 'reload schema';
