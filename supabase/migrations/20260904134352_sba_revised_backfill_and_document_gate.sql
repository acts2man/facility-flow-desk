-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Backfill residents already handled (no open alert) so they don't start alerting
UPDATE public.resident r
   SET sba_revised_for_move_in = lm.last_move_in,
       sba_revised_at = now(),
       sba_revised_by = 'migration:pre-existing, no open alert'
  FROM (SELECT resident_id, max(move_in_date) AS last_move_in
          FROM public.move_history GROUP BY resident_id) lm
 WHERE lm.resident_id = r.id
   AND r.sba_revised_for_move_in IS NULL
   AND EXISTS (SELECT 1 FROM public.billing_profile bp
                 JOIN public.payer_alias pa ON pa.id=bp.payer_alias_id
                WHERE bp.resident_id=r.id AND bp.status='active'
                  AND COALESCE(bp.is_soft_deleted,false)=false
                  AND pa.canonical='mastercare_long_term')
   AND COALESCE(r.is_soft_deleted,false)=false
   AND r.status NOT IN ('deceased','discharged','voluntary_left','evicted','archived')
   AND NOT EXISTS (SELECT 1 FROM public.system_alert sa
                    WHERE sa.resident_id=r.id
                      AND sa.alert_type='revised_sba_needed'
                      AND sa.resolved_at IS NULL);

CREATE OR REPLACE FUNCTION public.sync_revised_sba_alerts()
RETURNS text
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_resolved int;
  v_raised int;
BEGIN
  -- A revised SBA carries the SAME authorization date as the original, so
  -- sba_received_at can never prove one exists. The only proof is an SBA
  -- document uploaded and linked to the transfer it covers.

  -- 1) AUTO-RESOLVE
  WITH cleared AS (
    UPDATE public.system_alert sa
    SET resolved_at = now(),
        resolved_by = 'automation:sync_revised_sba_alerts',
        resolved_notes = 'Revised SBA on file for current placement (auto-resolved)'
    FROM public.resident r
    LEFT JOIN LATERAL (
      SELECT MAX(mh.move_in_date) AS last_move_in
      FROM public.move_history mh WHERE mh.resident_id = r.id
    ) lm ON true
    WHERE sa.alert_type = 'revised_sba_needed'
      AND sa.resolved_at IS NULL
      AND sa.resident_id = r.id
      AND (
        lm.last_move_in IS NULL
        OR r.sba_revised_for_move_in >= lm.last_move_in
        OR r.sba_transfer_waived_at::date >= lm.last_move_in
        OR r.wrap_packet_resolved_at::date > lm.last_move_in
      )
    RETURNING 1
  )
  SELECT count(*) INTO v_resolved FROM cleared;

  -- 2) RAISE
  WITH raised AS (
    INSERT INTO public.system_alert (
      alert_type, alert_domain, severity, assigned_role, notify_roles,
      resident_id, facility_id, triggered_at, triggered_by_action,
      context_key, title, description, action_url
    )
    SELECT
      'revised_sba_needed', 'billing', 'warning',
      'resident_services_coordinator', ARRAY['accounting_manager']::text[],
      r.id, lm.to_facility_id, now(), 'sync_revised_sba_alerts',
      'revised_sba_needed_' || r.id,
      'Revised SBA needed after transfer',
      r.first_name || ' ' || r.last_name || ' transferred facilities on '
        || to_char(lm.last_move_in, 'Mon DD, YYYY')
        || '. MasterCare requires a revised SBA naming the new facility before '
        || 'Long-Term billing there is valid. Upload the signed revised SBA to close this alert.',
      '/residents/' || r.id || '?tab=billing'
    FROM public.resident r
    JOIN public.billing_profile bp ON bp.resident_id = r.id
    JOIN public.payer_alias pa ON pa.id = bp.payer_alias_id
    JOIN LATERAL (
      SELECT mh.to_facility_id, mh.move_in_date AS last_move_in
      FROM public.move_history mh WHERE mh.resident_id = r.id
      ORDER BY mh.move_in_date DESC LIMIT 1
    ) lm ON true
    WHERE pa.canonical = 'mastercare_long_term'
      AND bp.status = 'active'
      AND COALESCE(bp.is_soft_deleted, false) = false
      AND COALESCE(r.is_soft_deleted, false) = false
      AND r.status NOT IN ('deceased','discharged','voluntary_left','evicted','archived')
      AND COALESCE(r.sba_revised_for_move_in, '1900-01-01'::date) < lm.last_move_in
      AND COALESCE(r.sba_transfer_waived_at::date, '1900-01-01'::date) < lm.last_move_in
      AND COALESCE(r.wrap_packet_resolved_at::date, '1900-01-01'::date) <= lm.last_move_in
      AND NOT EXISTS (
        SELECT 1 FROM public.system_alert s2
        WHERE s2.context_key = 'revised_sba_needed_' || r.id
          AND s2.resolved_at IS NULL
      )
    RETURNING 1
  )
  SELECT count(*) INTO v_raised FROM raised;

  RETURN 'revised_sba: raised ' || v_raised || ', resolved ' || v_resolved;
END;
$fn$;
