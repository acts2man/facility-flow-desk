-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.record_face_sheet_access(
  p_resident_id text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $fix$
DECLARE
  v_claims      jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_actor_id    uuid  := auth.uid();
  v_actor_email text;
  v_actor_name  text;
  v_source      text;
  v_headers     jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  v_ip          text;
  v_ua          text;
BEGIN
  IF p_resident_id IS NULL OR btrim(p_resident_id) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'resident_id is required.');
  END IF;

  IF v_actor_id IS NOT NULL THEN
    select up.email,
           coalesce(
             nullif(trim(coalesce(up.first_name,'') || ' ' || coalesce(up.last_name,'')), ''),
             nullif(trim(up.display_name), ''),
             'Unknown User (' || left(up.id::text, 8) || ')'
           )
      into v_actor_email, v_actor_name
      from user_profile up
     where up.id = v_actor_id;
    v_source      := 'user';
    v_actor_email := coalesce(v_actor_email, v_claims ->> 'email');
    v_actor_name  := coalesce(v_actor_name,  v_claims ->> 'email', 'Unknown User');
  ELSE
    v_source     := 'automation';
    v_actor_name := 'System / Automation';
  END IF;

  v_ip := nullif(trim(split_part(coalesce(v_headers ->> 'x-forwarded-for',''), ',', 1)), '');
  v_ua := v_headers ->> 'user-agent';

  INSERT INTO public.audit_log (
    occurred_at, actor_id, actor_email, actor_name, source,
    event_category, action, entity_type, entity_id, resident_id,
    ip_address, user_agent, notes
  ) VALUES (
    now(), v_actor_id, v_actor_email, v_actor_name, v_source,
    'access', 'face_sheet_generated', 'resident', p_resident_id, p_resident_id,
    v_ip, v_ua, 'Resident face sheet generated (printable PHI summary).'
  );

  RETURN jsonb_build_object('ok', true, 'resident_id', p_resident_id);
END $fix$;

REVOKE ALL ON FUNCTION public.record_face_sheet_access(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_face_sheet_access(text) TO authenticated;

NOTIFY pgrst, 'reload schema';
