CREATE OR REPLACE FUNCTION public.swap_resident_bed_assignments(p_pairs jsonb, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_results jsonb := '[]'::jsonb;
  v_pair jsonb;
  v_a_id uuid; v_b_id uuid;
  v_a_count int; v_b_count int;
  v_a_assign_id uuid; v_b_assign_id uuid;
  v_a_bed_id uuid; v_b_bed_id uuid;
  v_a_bed_label text; v_b_bed_label text;
  v_a_room_id uuid; v_b_room_id uuid;
  v_a_room_number text; v_b_room_number text;
  v_a_room_type text; v_b_room_type text;
  v_a_facility_id uuid; v_b_facility_id uuid;
  v_a_name text; v_b_name text;
  v_a_gender text; v_b_gender text;
  v_a_gnorm text; v_b_gnorm text;
  v_warnings jsonb; v_occupancy jsonb;
  v_resident_a jsonb; v_resident_b jsonb;
  v_status text;
BEGIN
  FOR v_pair IN SELECT jsonb_array_elements(p_pairs)
  LOOP
    v_warnings := '[]'::jsonb;
    v_a_id := (v_pair->>'resident_a_id')::uuid;
    v_b_id := (v_pair->>'resident_b_id')::uuid;

    IF v_a_id IS NULL OR v_b_id IS NULL THEN
      v_results := v_results || jsonb_build_object('status','skipped','error','Missing resident id');
      CONTINUE;
    END IF;
    IF v_a_id = v_b_id THEN
      v_results := v_results || jsonb_build_object('status','skipped','error','Cannot swap a resident with themselves');
      CONTINUE;
    END IF;

    SELECT count(*) INTO v_a_count FROM assignment WHERE resident_id = v_a_id AND status='active';
    SELECT count(*) INTO v_b_count FROM assignment WHERE resident_id = v_b_id AND status='active';
    IF v_a_count <> 1 THEN
      v_results := v_results || jsonb_build_object('status','skipped','error', format('First resident does not have exactly one active assignment (found %s)', v_a_count));
      CONTINUE;
    END IF;
    IF v_b_count <> 1 THEN
      v_results := v_results || jsonb_build_object('status','skipped','error', format('Second resident does not have exactly one active assignment (found %s)', v_b_count));
      CONTINUE;
    END IF;

    SELECT a.id, b.id, b.bed_label, r.id, r.room_number, r.room_type, r.facility_id
      INTO v_a_assign_id, v_a_bed_id, v_a_bed_label, v_a_room_id, v_a_room_number, v_a_room_type, v_a_facility_id
    FROM assignment a JOIN bed b ON b.id=a.bed_id JOIN room r ON r.id=b.room_id
    WHERE a.resident_id = v_a_id AND a.status='active' LIMIT 1;

    SELECT a.id, b.id, b.bed_label, r.id, r.room_number, r.room_type, r.facility_id
      INTO v_b_assign_id, v_b_bed_id, v_b_bed_label, v_b_room_id, v_b_room_number, v_b_room_type, v_b_facility_id
    FROM assignment a JOIN bed b ON b.id=a.bed_id JOIN room r ON r.id=b.room_id
    WHERE a.resident_id = v_b_id AND a.status='active' LIMIT 1;

    IF v_a_assign_id IS NULL OR v_b_assign_id IS NULL THEN
      v_results := v_results || jsonb_build_object('status','skipped','error','Could not resolve bed/room for one of the residents');
      CONTINUE;
    END IF;

    IF v_a_facility_id IS DISTINCT FROM v_b_facility_id THEN
      v_results := v_results || jsonb_build_object('status','skipped','error','Cross-facility swaps are not allowed. Use Transfers to move a resident to another home.');
      CONTINUE;
    END IF;

    SELECT btrim(coalesce(first_name,'')||' '||coalesce(last_name,'')), gender INTO v_a_name, v_a_gender FROM resident WHERE id=v_a_id;
    SELECT btrim(coalesce(first_name,'')||' '||coalesce(last_name,'')), gender INTO v_b_name, v_b_gender FROM resident WHERE id=v_b_id;

    v_a_gnorm := CASE WHEN lower(coalesce(v_a_gender,'')) LIKE 'f%' THEN 'female' WHEN lower(coalesce(v_a_gender,'')) LIKE 'm%' THEN 'male' ELSE NULL END;
    v_b_gnorm := CASE WHEN lower(coalesce(v_b_gender,'')) LIKE 'f%' THEN 'female' WHEN lower(coalesce(v_b_gender,'')) LIKE 'm%' THEN 'male' ELSE NULL END;

    IF v_b_room_type='shared_female' AND v_a_gnorm IS DISTINCT FROM 'female' THEN
      v_warnings := v_warnings || to_jsonb(format('%s would move into a female room (%s).', v_a_name, v_b_room_number));
    END IF;
    IF v_b_room_type='shared_male' AND v_a_gnorm IS DISTINCT FROM 'male' THEN
      v_warnings := v_warnings || to_jsonb(format('%s would move into a male room (%s).', v_a_name, v_b_room_number));
    END IF;
    IF v_a_room_type='shared_female' AND v_b_gnorm IS DISTINCT FROM 'female' THEN
      v_warnings := v_warnings || to_jsonb(format('%s would move into a female room (%s).', v_b_name, v_a_room_number));
    END IF;
    IF v_a_room_type='shared_male' AND v_b_gnorm IS DISTINCT FROM 'male' THEN
      v_warnings := v_warnings || to_jsonb(format('%s would move into a male room (%s).', v_b_name, v_a_room_number));
    END IF;

    SELECT coalesce(jsonb_object_agg(rn, c), '{}'::jsonb) INTO v_occupancy FROM (
      SELECT r.room_number AS rn, count(*) AS c
      FROM assignment a JOIN bed b ON b.id=a.bed_id JOIN room r ON r.id=b.room_id
      WHERE a.status='active' AND r.id IN (v_a_room_id, v_b_room_id)
      GROUP BY r.room_number
    ) t;

    v_resident_a := jsonb_build_object('name', v_a_name, 'gender', v_a_gender,
      'before', jsonb_build_object('room', v_a_room_number, 'bed_label', v_a_bed_label, 'room_type', v_a_room_type),
      'after',  jsonb_build_object('room', v_b_room_number, 'bed_label', v_b_bed_label, 'room_type', v_b_room_type));
    v_resident_b := jsonb_build_object('name', v_b_name, 'gender', v_b_gender,
      'before', jsonb_build_object('room', v_b_room_number, 'bed_label', v_b_bed_label, 'room_type', v_b_room_type),
      'after',  jsonb_build_object('room', v_a_room_number, 'bed_label', v_a_bed_label, 'room_type', v_a_room_type));

    IF p_dry_run THEN
      v_status := 'would_swap';
    ELSE
      UPDATE assignment
         SET bed_id = CASE id WHEN v_a_assign_id THEN v_b_bed_id WHEN v_b_assign_id THEN v_a_bed_id END,
             updated_at = now()
       WHERE id IN (v_a_assign_id, v_b_assign_id);
      UPDATE resident
         SET assigned_bed_id  = CASE id WHEN v_a_id THEN v_b_bed_id  WHEN v_b_id THEN v_a_bed_id  END,
             assigned_room_id = CASE id WHEN v_a_id THEN v_b_room_id WHEN v_b_id THEN v_a_room_id END,
             updated_at = now()
       WHERE id IN (v_a_id, v_b_id);
      v_status := 'swapped';
    END IF;

    v_results := v_results || jsonb_build_object(
      'status', v_status, 'error', NULL,
      'resident_a', v_resident_a, 'resident_b', v_resident_b,
      'warnings', v_warnings, 'occupancy', v_occupancy);
  END LOOP;

  RETURN jsonb_build_object('results', v_results, 'error', NULL);
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('results', v_results, 'error', SQLERRM);
END;
$function$
