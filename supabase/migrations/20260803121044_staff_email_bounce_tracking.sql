-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Email deliverability state on the staff record.
-- Set by the resend-inbound webhook on a HARD bounce or spam complaint.
-- A suppressed address is functionally identical to no address: eight timesheet
-- links were "sent" to apiniu737@yahoo.com and none arrived.
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS email_bounced_at timestamptz;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS email_bounce_reason text;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS email_bounce_detail text;

COMMENT ON COLUMN public.staff.email_bounced_at IS
  'When this address was first confirmed undeliverable. NULL = deliverable as far as we know.';
COMMENT ON COLUMN public.staff.email_bounce_reason IS
  'hard_bounce | complaint. Transient bounces and delivery delays never set this.';

CREATE INDEX IF NOT EXISTS idx_staff_email_bouncing
  ON public.staff (id) WHERE email_bounced_at IS NOT NULL;

-- Editing the address clears the flag so the new one is tried.
CREATE OR REPLACE FUNCTION public.staff_clear_email_bounce_on_change()
RETURNS trigger LANGUAGE plpgsql AS $fix$
begin
  if NEW.contact_email IS DISTINCT FROM OLD.contact_email
     and OLD.email_bounced_at is not null then
    NEW.email_bounced_at   := null;
    NEW.email_bounce_reason := null;
    NEW.email_bounce_detail := null;
  end if;
  return NEW;
end $fix$;

DROP TRIGGER IF EXISTS trg_staff_clear_email_bounce ON public.staff;
CREATE TRIGGER trg_staff_clear_email_bounce
  BEFORE UPDATE ON public.staff
  FOR EACH ROW EXECUTE FUNCTION public.staff_clear_email_bounce_on_change();
