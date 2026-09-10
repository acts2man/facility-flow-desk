-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Foundational, additive scaffolding for the clock-in rail. No existing data touched.

-- 1) timecard: add clock-in/out + scheduled window + link back to the shift.
--    Keeps the day-based model intact (one row per work_date); clock times layer on top.
ALTER TABLE public.timecard
  ADD COLUMN IF NOT EXISTS clock_in              timestamptz,
  ADD COLUMN IF NOT EXISTS clock_out             timestamptz,
  ADD COLUMN IF NOT EXISTS scheduled_start       timestamptz,
  ADD COLUMN IF NOT EXISTS scheduled_end         timestamptz,
  ADD COLUMN IF NOT EXISTS schedule_assignment_id uuid,
  ADD COLUMN IF NOT EXISTS clock_source          text,   -- 'tablet' | 'paper' | 'import'
  ADD COLUMN IF NOT EXISTS device_id             text;

-- 2) schedule_assignment: caregiver acknowledgment step + missed-shift tracking.
ALTER TABLE public.schedule_assignment
  ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS acknowledged_by uuid,
  ADD COLUMN IF NOT EXISTS missed_shift    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS missed_reason   text;

-- 3) overage_request: 1099-correct "overage" approval flow (never "overtime").
CREATE TABLE IF NOT EXISTS public.overage_request (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  timecard_id          uuid REFERENCES public.timecard(id)  ON DELETE CASCADE,
  schedule_assignment_id uuid REFERENCES public.schedule_assignment(id) ON DELETE SET NULL,
  staff_id             uuid NOT NULL REFERENCES public.staff(id),
  facility_id          uuid REFERENCES public.facility(id),
  llc_id               text,
  requested_by_system  boolean NOT NULL DEFAULT true,
  reason               text,
  overage_minutes      integer,
  status               text NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending','approved','denied')),
  approved_by          text,
  approved_at          timestamptz,
  denied_reason        text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- Helpful indexes for the rail.
CREATE INDEX IF NOT EXISTS idx_timecard_sched_asg      ON public.timecard(schedule_assignment_id);
CREATE INDEX IF NOT EXISTS idx_overage_req_timecard    ON public.overage_request(timecard_id);
CREATE INDEX IF NOT EXISTS idx_overage_req_staff_status ON public.overage_request(staff_id, status);
CREATE INDEX IF NOT EXISTS idx_sched_asg_missed        ON public.schedule_assignment(missed_shift) WHERE missed_shift;

-- RLS: enable, with the SAME authenticated placeholder the sibling pay tables use today.
-- Flagged to be hardened alongside all workforce tables in the RLS phase (Prompt 94).
ALTER TABLE public.overage_request ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS authenticated_all ON public.overage_request;
CREATE POLICY authenticated_all ON public.overage_request
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
