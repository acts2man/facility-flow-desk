-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE TABLE IF NOT EXISTS public.schedule_assignment (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id      uuid NOT NULL REFERENCES public.staff(id)    ON DELETE RESTRICT,
  facility_id   uuid NOT NULL REFERENCES public.facility(id) ON DELETE RESTRICT,
  service_date  date NOT NULL,
  slot          smallint NOT NULL DEFAULT 1,
  shift_start   timestamptz NOT NULL,
  shift_end     timestamptz NOT NULL,
  status        text NOT NULL DEFAULT 'scheduled',
  source        text NOT NULL DEFAULT 'manual',
  note          text,
  created_by    uuid REFERENCES public.staff(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_assignment UNIQUE (facility_id, service_date, slot),
  CONSTRAINT chk_shift_order CHECK (shift_end > shift_start),
  CONSTRAINT chk_slot CHECK (slot BETWEEN 1 AND 4)
);
CREATE INDEX IF NOT EXISTS ix_assign_date  ON public.schedule_assignment (service_date);
CREATE INDEX IF NOT EXISTS ix_assign_staff ON public.schedule_assignment (staff_id, service_date);
CREATE INDEX IF NOT EXISTS ix_assign_fac   ON public.schedule_assignment (facility_id, service_date);

CREATE TABLE IF NOT EXISTS public.time_off (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id    uuid NOT NULL REFERENCES public.staff(id) ON DELETE CASCADE,
  scope       text NOT NULL,
  reason      text,
  starts_on   date NOT NULL,
  ends_on     date,
  note        text,
  created_by  uuid REFERENCES public.staff(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_scope  CHECK (scope IN ('today','week','range','indefinite','permanent')),
  CONSTRAINT chk_range  CHECK (ends_on IS NULL OR ends_on >= starts_on)
);
CREATE INDEX IF NOT EXISTS ix_timeoff_staff ON public.time_off (staff_id, starts_on);
