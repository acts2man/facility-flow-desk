-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.raise_attendance_alert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $fix$
DECLARE
  v_staff text; v_home text; v_llc text; v_day text;
  v_type text; v_sev text; v_title text; v_desc text;
BEGIN
  -- Only when the answer actually changes, so re-taps never spam the alert list.
  IF NEW.ack_status IS NOT DISTINCT FROM OLD.ack_status
     AND NEW.expected_arrival IS NOT DISTINCT FROM OLD.expected_arrival
     AND NEW.exception_type IS NOT DISTINCT FROM OLD.exception_type THEN
    RETURN NEW;
  END IF;

  SELECT s.first_name||' '||s.last_name INTO v_staff FROM staff s WHERE s.id = NEW.staff_id;
  SELECT f.display_name, f.llc_id INTO v_home, v_llc FROM facility f WHERE f.id = NEW.facility_id;
  v_day := to_char(NEW.shift_start AT TIME ZONE 'America/Los_Angeles', 'Dy Mon DD');

  IF NEW.exception_type = 'no_call_no_show' AND COALESCE(OLD.exception_type,'') <> 'no_call_no_show' THEN
    v_type := 'no_call_no_show'; v_sev := 'critical';
    v_title := COALESCE(v_staff,'A caregiver')||' — no call, no show';
    v_desc  := COALESCE(v_staff,'A caregiver')||' did not arrive and did not call. '||COALESCE(v_home,'')||' — '||v_day||'.';
  ELSIF NEW.ack_status = 'absent' THEN
    v_type := 'caregiver_absent'; v_sev := 'critical';
    v_title := COALESCE(v_staff,'A caregiver')||' cannot come in';
    v_desc  := COALESCE(v_staff,'A caregiver')||' cannot work '||v_day||' at '||COALESCE(v_home,'')||
               CASE WHEN NEW.absence_reason IS NOT NULL THEN ' — '||NEW.absence_reason ELSE '' END||'. Coverage needed.';
  ELSIF NEW.ack_status = 'late' THEN
    v_type := 'caregiver_late'; v_sev := 'warning';
    v_title := COALESCE(v_staff,'A caregiver')||' will be late';
    v_desc  := COALESCE(v_staff,'A caregiver')||' expects to arrive at '||
               COALESCE(to_char(NEW.expected_arrival,'HH12:MI AM'),'an unknown time')||
               ' on '||v_day||' at '||COALESCE(v_home,'')||'.';
  ELSE
    RETURN NEW;  -- confirmed or cleared: nothing to raise
  END IF;

  INSERT INTO system_alert (alert_domain, alert_type, severity, assigned_role,
                            facility_id, llc_id, triggered_at, triggered_by_action,
                            context_key, title, description, action_url,
                            source_entity_type, source_entity_id)
  VALUES ('workforce', v_type, v_sev, 'home_director',
          NEW.facility_id, v_llc, now(), 'attendance_change',
          'attendance:'||NEW.id::text||':'||v_type, v_title, v_desc, '/scheduling',
          'schedule_assignment', NEW.id::text);

  RETURN NEW;
END; $fix$;

DROP TRIGGER IF EXISTS trg_attendance_alert ON schedule_assignment;
CREATE TRIGGER trg_attendance_alert
AFTER UPDATE ON schedule_assignment
FOR EACH ROW EXECUTE FUNCTION public.raise_attendance_alert();
