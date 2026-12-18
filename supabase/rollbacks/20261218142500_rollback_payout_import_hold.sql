-- Rollback for 20261218142500: restore check_unbacked_paid_timecards (live body), remove the reconcile function and the
-- hold table. The next daily run of the check re-opens alerts for every group still unbacked.
CREATE OR REPLACE FUNCTION public.check_unbacked_paid_timecards(p_dry_run boolean DEFAULT true, p_promote_warnings boolean DEFAULT false)
 RETURNS TABLE(staff_id uuid, worker text, llc_id text, llc_name text, period_start date, period_end date, days_count integer, days numeric, rate numeric, estimated numeric, marked_paid_on date, severity text, age_days integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  r       record;
  v_today date := (now() AT TIME ZONE 'America/Los_Angeles')::date;
BEGIN
  -- Payroll tier only (can_run_payout), plus the two callers that have no
  -- signed-in user: the daily pg_cron job check-unbacked-paid-timecards
  -- (runs as postgres, no SET ROLE, no JWT) and a service-role call. Inside
  -- SECURITY DEFINER current_user is always the owner, so the caller is read
  -- from the 'role' setting, which SET ROLE sets and a definer call leaves
  -- alone. Anyone else: a dry run gets zero rows; p_dry_run => false writes
  -- system_alert, so it is refused.
  IF NOT (SELECT public.can_run_payout())
     AND NOT (auth.uid() IS NULL
              AND (current_setting('role') = 'service_role'
                   OR (current_setting('role') = 'none' AND session_user = 'postgres'))) THEN
    IF NOT p_dry_run THEN
      RAISE EXCEPTION 'Not authorized to run the unbacked paid timecard check' USING ERRCODE = '42501';
    END IF;
    RETURN;
  END IF;
  DROP TABLE IF EXISTS _unbacked;
  CREATE TEMP TABLE _unbacked ON COMMIT DROP AS
  WITH grp AS (
    SELECT v.staff_id, max(v.worker) AS worker, v.llc_id, max(v.llc_name) AS llc_name,
           v.period_start, v.period_end,
           count(*)::int AS days_count,
           sum(v.pay_days) AS days,
           max(v.rate) AS rate,
           round(sum(v.pay_days * v.rate), 2) AS estimated,
           max(v.updated_at AT TIME ZONE 'America/Los_Angeles')::date AS marked_paid_on
      FROM public.v_unbacked_paid_timecard v
     GROUP BY v.staff_id, v.llc_id, v.period_start, v.period_end
  )
  SELECT g.*,
         (v_today - g.period_end)::int AS age_days,
         CASE WHEN g.estimated > 2000 OR g.period_end < v_today - 30
              THEN 'critical' ELSE 'warning' END AS severity
    FROM grp g;

  IF NOT p_dry_run THEN
    FOR r IN SELECT * FROM _unbacked LOOP
      INSERT INTO system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
        title, description, action_url, triggered_at, source_entity_type, source_entity_id,
        llc_id, escalation_status, promotable)
      VALUES ('paid_without_payment_record', 'workforce',
        r.severity,
        ARRAY['executive_director','accounting_manager'],
        'unbacked_paid:' || r.staff_id::text || ':' || r.llc_id || ':' || r.period_start::text,
        r.worker || ' shows ' || r.days_count || ' paid day(s) at ' || r.llc_name
          || ' with no payment on record',
        'Pay period ' || to_char(r.period_start, 'Mon DD') || ' - ' || to_char(r.period_end, 'Mon DD YYYY')
          || '. ' || r.days_count || ' day(s)'
          || COALESCE(' at $' || to_char(r.rate, 'FM999999.00') || '/day', '')
          || ', about $' || to_char(COALESCE(r.estimated, 0), 'FM999999.00') || '. '
          || 'The days were flipped to paid on ' || to_char(r.marked_paid_on, 'Mon DD YYYY')
          || ', but no contractor payment was ever recorded against them, so '
          || r.worker || ' is not showing as owed on any screen. '
          || 'Find the payment in the bank statement and record it on the Payments screen, '
          || 'or send the days back to approved if no payment was made.',
        '/payments?tab=unreconciled', now(), 'staff', r.staff_id::text,
        r.llc_id, 'none',
        (r.severity = 'critical' OR p_promote_warnings))
      ON CONFLICT DO NOTHING;
    END LOOP;

    UPDATE system_alert a
       SET resolved_at = now(), resolved_by = 'system',
           resolved_notes = 'Every day in this group now has a payment on record, or was reverted to approved.',
           updated_at = now()
     WHERE a.context_key LIKE 'unbacked_paid:%'
       AND a.resolved_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM _unbacked g
          WHERE 'unbacked_paid:' || g.staff_id::text || ':' || g.llc_id || ':' || g.period_start::text
                = a.context_key);
  END IF;

  RETURN QUERY
    SELECT g.staff_id, g.worker, g.llc_id, g.llc_name, g.period_start, g.period_end,
           g.days_count, g.days, g.rate, g.estimated, g.marked_paid_on, g.severity, g.age_days
      FROM _unbacked g
     ORDER BY g.estimated DESC, g.worker;
END;
$function$;
drop function if exists public.payout_import_hold_reconcile(boolean, boolean);
drop table if exists public.payout_import_hold;
