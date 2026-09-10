-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.sync_payer_auth_tasks()
RETURNS text
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_rsc uuid;
  v_closed int := 0;
  v_missing int := 0;
  v_expiring int := 0;
  n int;
BEGIN
  SELECT id INTO v_rsc FROM public.user_profile
   WHERE lower(email) = 'sacramentoseniorcare1@gmail.com' LIMIT 1;

  -------------------------------------------------------------------
  -- 1) AUTO-CLOSE: authorization now has a full window ending >30 days out
  -------------------------------------------------------------------
  UPDATE public.task t
     SET status = 'approved',
         completed_flag = true,
         completed_datetime = now(),
         completed_by = 'automation:sync_payer_auth_tasks',
         closed_at = now(),
         snoozed_until = NULL,
         last_activity_at = now(),
         updated_at = now()
   WHERE t.task_type = 'auth_renewal'
     AND t.source_entity_type = 'billing_profile'
     AND t.status NOT IN ('approved','cancelled')
     AND EXISTS (
       SELECT 1 FROM public.billing_profile bp
        WHERE bp.id = t.source_entity_id
          AND bp.authorization_start_date IS NOT NULL
          AND bp.authorization_exp_date IS NOT NULL
          AND bp.authorization_exp_date > current_date + 30
     );
  GET DIAGNOSTICS n = ROW_COUNT; v_closed := n;

  -- also close tasks whose profile went inactive / resident left
  UPDATE public.task t
     SET status = 'cancelled', closed_at = now(), snoozed_until = NULL, updated_at = now()
   WHERE t.task_type = 'auth_renewal'
     AND t.source_entity_type = 'billing_profile'
     AND t.status NOT IN ('approved','cancelled')
     AND NOT EXISTS (
       SELECT 1
         FROM public.billing_profile bp
         JOIN public.payer_alias pa ON pa.id = bp.payer_alias_id
         JOIN public.resident r ON r.id = bp.resident_id
        WHERE bp.id = t.source_entity_id
          AND bp.billing_active = true
          AND COALESCE(bp.is_soft_deleted,false) = false
          AND pa.authorization_required = true
          AND pa.canonical IN ('ils','asc','calaim','alta')
          AND COALESCE(r.is_soft_deleted,false) = false
          AND r.status NOT IN ('deceased','discharged','voluntary_left','evicted','archived')
     );

  -------------------------------------------------------------------
  -- 2) RAISE: profile on a windowed payer with NO authorization dates
  -------------------------------------------------------------------
  WITH src AS (
    SELECT bp.id AS profile_id, bp.resident_id, r.assigned_facility_id AS facility_id,
           pa.alias, trim(coalesce(r.first_name,'')||' '||coalesce(r.last_name,'')) AS resident_name
      FROM public.billing_profile bp
      JOIN public.payer_alias pa ON pa.id = bp.payer_alias_id
      JOIN public.resident r ON r.id = bp.resident_id
     WHERE pa.canonical IN ('ils','asc','calaim','alta')
       AND pa.authorization_required = true
       AND bp.billing_active = true
       AND COALESCE(bp.is_soft_deleted,false) = false
       AND COALESCE(r.is_soft_deleted,false) = false
       AND r.status NOT IN ('deceased','discharged','voluntary_left','evicted','archived')
       AND (bp.authorization_start_date IS NULL OR bp.authorization_exp_date IS NULL)
       AND NOT EXISTS (
         SELECT 1 FROM public.task t
          WHERE t.task_type = 'auth_renewal'
            AND t.source_entity_type = 'billing_profile'
            AND t.source_entity_id = bp.id
            AND t.status NOT IN ('approved','cancelled')
       )
  ), ins AS (
    INSERT INTO public.task (
      task_type, source, source_entity_type, source_entity_id,
      resident_id, facility_id, client_name,
      title, description, acceptance_criteria,
      due_date, status, priority, assigned_to, last_activity_at
    )
    SELECT 'auth_renewal', 'auto', 'billing_profile', src.profile_id,
           src.resident_id, src.facility_id, src.resident_name,
           src.alias || ' authorization dates missing — ' || src.resident_name,
           src.alias || ' authorizes this resident for a fixed period, but no authorization start or end date is on file. '
             || 'Pull the authorization letter and enter both dates on the billing profile. Billing is at risk until this is recorded.',
           'Authorization start date and end date are entered on the ' || src.alias || ' billing profile.',
           current_date, 'pending', 'high', v_rsc, now()
      FROM src
    RETURNING 1
  )
  SELECT count(*) INTO v_missing FROM ins;

  -------------------------------------------------------------------
  -- 3) RAISE: authorization expiring within 30 days (or already expired)
  -------------------------------------------------------------------
  WITH src AS (
    SELECT bp.id AS profile_id, bp.resident_id, r.assigned_facility_id AS facility_id,
           pa.alias, bp.authorization_exp_date AS exp,
           bp.loa_reference_number AS ref,
           trim(coalesce(r.first_name,'')||' '||coalesce(r.last_name,'')) AS resident_name
      FROM public.billing_profile bp
      JOIN public.payer_alias pa ON pa.id = bp.payer_alias_id
      JOIN public.resident r ON r.id = bp.resident_id
     WHERE pa.canonical IN ('ils','asc','calaim','alta')
       AND pa.authorization_required = true
       AND bp.billing_active = true
       AND COALESCE(bp.is_soft_deleted,false) = false
       AND COALESCE(r.is_soft_deleted,false) = false
       AND r.status NOT IN ('deceased','discharged','voluntary_left','evicted','archived')
       AND bp.authorization_exp_date IS NOT NULL
       AND bp.authorization_exp_date <= current_date + 30
       AND NOT EXISTS (
         SELECT 1 FROM public.task t
          WHERE t.task_type = 'auth_renewal'
            AND t.source_entity_type = 'billing_profile'
            AND t.source_entity_id = bp.id
            AND t.status NOT IN ('approved','cancelled')
       )
  ), ins AS (
    INSERT INTO public.task (
      task_type, source, source_entity_type, source_entity_id,
      resident_id, facility_id, client_name,
      title, description, acceptance_criteria,
      due_date, status, priority, assigned_to, last_activity_at
    )
    SELECT 'auth_renewal', 'auto', 'billing_profile', src.profile_id,
           src.resident_id, src.facility_id, src.resident_name,
           src.alias || ' authorization '
             || CASE WHEN src.exp < current_date THEN 'EXPIRED' ELSE 'expiring' END
             || ' — ' || src.resident_name,
           src.alias || ' authorization' || coalesce(' #'||src.ref,'')
             || CASE WHEN src.exp < current_date
                     THEN ' EXPIRED on ' || src.exp::text || ' (' || (current_date - src.exp)::text || ' days ago).'
                     ELSE ' expires ' || src.exp::text || ' (' || (src.exp - current_date)::text || ' days).' END
             || ' Contact ' || src.alias || ' to obtain the renewed authorization, then enter the new start and end dates on the billing profile.',
           'New authorization start and end dates are entered on the ' || src.alias || ' billing profile, with an end date in the future.',
           GREATEST(src.exp - 30, current_date), 'pending', 'high', v_rsc, now()
      FROM src
    RETURNING 1
  )
  SELECT count(*) INTO v_expiring FROM ins;

  -------------------------------------------------------------------
  -- 4) UNSNOOZE anything whose snooze has run out
  -------------------------------------------------------------------
  UPDATE public.task
     SET snoozed_until = NULL, updated_at = now()
   WHERE task_type = 'auth_renewal'
     AND snoozed_until IS NOT NULL
     AND snoozed_until <= current_date;

  RETURN format('payer auth tasks — missing-dates %s, expiring %s, auto-closed %s.',
                v_missing, v_expiring, v_closed);
END;
$fn$;
