-- Face Sheet PHI-access audit event — record_face_sheet_access RPC.
--
-- WHY AN RPC: public.audit_log is append-only and deliberately has NO insert
-- grant for `authenticated` (see 20260705000000_audit_trail_phase1.sql, step 4
-- "revoke all ... grant select"). Every existing row is written server-side by
-- record_audit_event(), the AFTER-trigger recorder on mutating tables. The face
-- sheet is a PHI *access* event on a read-only view, so no table mutation fires
-- and there is nothing for that trigger to catch. This function is the access
-- counterpart: same table, same column semantics, same actor resolution
-- (auth.uid() -> user_profile, JWT-email fallback), written under SECURITY
-- DEFINER so the append-only grant stays intact for clients.
--
-- The caller supplies ONLY the resident id. actor, timestamp, source, IP and
-- user-agent are all derived server-side and cannot be spoofed from the client.
--
-- Rows land with event_category = 'access' (vs 'mutation' for the trigger
-- recorder) and action = 'face_sheet_generated'. The Audit Log Viewer
-- (/audit-log, list_audit_log) already filters on action / event_category, so
-- these surface there with no viewer change.
--
-- APPLY THIS MANUALLY: Postgres functions are NOT auto-applied from the repo.
-- Run this in the Supabase SQL editor before publishing the frontend.
-- Idempotent — safe to re-run.

CREATE OR REPLACE FUNCTION public.record_face_sheet_access(
  p_resident_id text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  -- Actor resolution mirrors record_audit_event() verbatim (same name-fallback
  -- chain, same JWT-email backstop) so 'access' rows and 'mutation' rows render
  -- identically in the Audit Log Viewer.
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
END $function$;

-- Only signed-in users may record an access event. The function never trusts a
-- client-supplied actor, so this grant cannot be used to forge audit rows.
REVOKE ALL ON FUNCTION public.record_face_sheet_access(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_face_sheet_access(text) TO authenticated;
