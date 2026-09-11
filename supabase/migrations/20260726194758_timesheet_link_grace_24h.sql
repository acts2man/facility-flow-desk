-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- A caregiver's link must stay valid for 24 hours AFTER their shift ends.
-- The issuing edge function still computes shift_end + 15 minutes; this trigger
-- is the authoritative rule so no writer can produce a short-lived link.
-- Real behaviour: submissions have landed 68 minutes and 7 hours after shift end.
CREATE OR REPLACE FUNCTION public.enforce_timesheet_link_grace()
 RETURNS trigger LANGUAGE plpgsql AS $fix$
declare v_end timestamptz;
begin
  select sa.shift_end into v_end
    from public.schedule_assignment sa
   where sa.id = NEW.schedule_assignment_id;

  if v_end is not null then
    NEW.valid_until := v_end + interval '24 hours';
  end if;
  return NEW;
end; $fix$;

DROP TRIGGER IF EXISTS trg_timesheet_link_grace ON public.timesheet_link;
CREATE TRIGGER trg_timesheet_link_grace
  BEFORE INSERT ON public.timesheet_link
  FOR EACH ROW EXECUTE FUNCTION public.enforce_timesheet_link_grace();
