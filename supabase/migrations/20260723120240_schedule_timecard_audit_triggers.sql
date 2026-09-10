-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.log_schedule_timecard_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $fix$
DECLARE
  v_actor uuid := auth.uid();
  v_email text; v_name text; v_source text;
  v_staff text; v_home text; v_date date;
  v_action text; v_changes jsonb := '{}'::jsonb;
  r record;
BEGIN
  SELECT email, full_name INTO v_email, v_name FROM user_profile WHERE id = v_actor;
  v_source := CASE WHEN v_actor IS NULL THEN 'system' ELSE 'app' END;

  r := COALESCE(NEW, OLD);
  SELECT s.first_name||' '||s.last_name INTO v_staff FROM staff s WHERE s.id = r.staff_id;
  SELECT f.display_name INTO v_home FROM facility f WHERE f.id = r.facility_id;
  v_date := CASE WHEN TG_TABLE_NAME = 'timecard' THEN r.work_date ELSE r.service_date END;

  IF TG_OP = 'INSERT' THEN
    v_action := CASE WHEN TG_TABLE_NAME='timecard' THEN 'timesheet_created' ELSE 'shift_assigned' END;
  ELSIF TG_OP = 'DELETE' THEN
    v_action := CASE WHEN TG_TABLE_NAME='timecard' THEN 'timesheet_deleted' ELSE 'shift_removed' END;
  ELSE
    v_action := CASE WHEN TG_TABLE_NAME='timecard' THEN 'timesheet_updated' ELSE 'shift_updated' END;
    -- Only record fields that actually changed.
    SELECT jsonb_object_agg(key, jsonb_build_object('from', o.value, 'to', n.value))
      INTO v_changes
    FROM jsonb_each(to_jsonb(OLD)) o
    JOIN jsonb_each(to_jsonb(NEW)) n USING (key)
    WHERE o.value IS DISTINCT FROM n.value
      AND key NOT IN ('updated_at','created_at');
    IF v_changes IS NULL OR v_changes = '{}'::jsonb THEN RETURN COALESCE(NEW, OLD); END IF;
  END IF;

  INSERT INTO audit_log (occurred_at, actor_id, actor_email, actor_name, source,
                         event_category, action, entity_type, entity_id, field_changes, notes)
  VALUES (now(), v_actor, v_email, COALESCE(v_name,'System / automated'), v_source,
          'workforce', v_action, TG_TABLE_NAME, r.id::text, v_changes,
          COALESCE(v_staff,'(unknown)')||' · '||COALESCE(v_home,'(unknown home)')||' · '||COALESCE(v_date::text,''));

  RETURN COALESCE(NEW, OLD);
END; $fix$;

DROP TRIGGER IF EXISTS trg_audit_schedule_assignment ON schedule_assignment;
CREATE TRIGGER trg_audit_schedule_assignment
AFTER INSERT OR UPDATE OR DELETE ON schedule_assignment
FOR EACH ROW EXECUTE FUNCTION public.log_schedule_timecard_change();

DROP TRIGGER IF EXISTS trg_audit_timecard ON timecard;
CREATE TRIGGER trg_audit_timecard
AFTER INSERT OR UPDATE OR DELETE ON timecard
FOR EACH ROW EXECUTE FUNCTION public.log_schedule_timecard_change();
