CREATE OR REPLACE FUNCTION public.update_llc_details(p_record_id uuid, p_legal_name text DEFAULT NULL::text, p_ein text DEFAULT NULL::text, p_license_number text DEFAULT NULL::text, p_pending_license_change boolean DEFAULT NULL::boolean, p_change_notes text DEFAULT NULL::text, p_effective_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_llc record;
  v_actor text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email', 'system');
  v_when timestamptz := now();
  v_count int := 0;
BEGIN
  SELECT * INTO v_llc FROM public.llc WHERE id = p_record_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'LLC not found');
  END IF;

  IF p_legal_name IS NOT NULL AND p_legal_name IS DISTINCT FROM v_llc.name THEN
    INSERT INTO public.llc_audit_log(llc_id, change_type, old_value, new_value, changed_by, changed_at, effective_date, notes)
    VALUES (v_llc.llc_id, 'legal_name', v_llc.name, p_legal_name, v_actor, v_when, p_effective_date, p_change_notes);
    v_count := v_count + 1;
  END IF;

  IF p_ein IS NOT NULL AND p_ein IS DISTINCT FROM v_llc.ein THEN
    INSERT INTO public.llc_audit_log(llc_id, change_type, old_value, new_value, changed_by, changed_at, effective_date, notes)
    VALUES (v_llc.llc_id, 'ein', v_llc.ein, p_ein, v_actor, v_when, p_effective_date, p_change_notes);
    v_count := v_count + 1;
  END IF;

  IF p_license_number IS NOT NULL AND p_license_number IS DISTINCT FROM v_llc.ccld THEN
    INSERT INTO public.llc_audit_log(llc_id, change_type, old_value, new_value, changed_by, changed_at, effective_date, notes)
    VALUES (v_llc.llc_id, 'license_number', v_llc.ccld, p_license_number, v_actor, v_when, p_effective_date, p_change_notes);
    v_count := v_count + 1;
  END IF;

  IF p_pending_license_change IS NOT NULL AND p_pending_license_change IS DISTINCT FROM v_llc.pending_license_change THEN
    INSERT INTO public.llc_audit_log(llc_id, change_type, old_value, new_value, changed_by, changed_at, effective_date, notes)
    VALUES (v_llc.llc_id, 'pending_license_change', v_llc.pending_license_change::text, p_pending_license_change::text, v_actor, v_when, p_effective_date, p_change_notes);
    v_count := v_count + 1;
  END IF;

  UPDATE public.llc SET
    name = coalesce(p_legal_name, name),
    ein = coalesce(p_ein, ein),
    ccld = coalesce(p_license_number, ccld),
    pending_license_change = coalesce(p_pending_license_change, pending_license_change),
    updated_at = now()
  WHERE id = p_record_id;

  RETURN jsonb_build_object('success', true, 'audit_entries_created', v_count);
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$
