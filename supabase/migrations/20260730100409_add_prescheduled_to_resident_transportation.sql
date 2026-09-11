-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.resident_transportation
  ADD COLUMN IF NOT EXISTS prescheduled_6_days boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS scheduled_on date,
  ADD COLUMN IF NOT EXISTS days_notice integer
    GENERATED ALWAYS AS (appointment_date - scheduled_on) STORED;

COMMENT ON COLUMN public.resident_transportation.prescheduled_6_days IS 'Checked when the ride was booked with the broker 6 or more days before the appointment.';
COMMENT ON COLUMN public.resident_transportation.scheduled_on IS 'Date the ride was actually booked with the broker. Optional, but enables days_notice.';
COMMENT ON COLUMN public.resident_transportation.days_notice IS 'Auto-calculated: appointment_date minus scheduled_on. Used to cross-check the prescheduled_6_days box.';
