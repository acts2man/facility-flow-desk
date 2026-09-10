-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.timecard
  ADD COLUMN IF NOT EXISTS contractor_payment_id uuid
    REFERENCES public.contractor_payment(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.timecard.contractor_payment_id IS
  'The contractor_payment that settled this day. A timecard cannot BECOME paid while this is null (trigger tg_timecard_paid_requires_payment). Null on a paid row means the money was never recorded - see check_unbacked_paid_timecards().';

CREATE INDEX IF NOT EXISTS idx_timecard_payment
  ON public.timecard(contractor_payment_id);

CREATE INDEX IF NOT EXISTS idx_timecard_paid_unbacked
  ON public.timecard(staff_id, work_date)
  WHERE status = 'paid' AND contractor_payment_id IS NULL;

ALTER TABLE public.system_alert
  ADD COLUMN IF NOT EXISTS promotable boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.system_alert.promotable IS
  'False = show on the alerts screen but do NOT mint a task. Written by check_unbacked_paid_timecards for its warning-severity groups so a large backlog does not arrive as hundreds of tasks at once.';

CREATE OR REPLACE FUNCTION public.tg_contractor_payment_stamp_timecards()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NEW.covered_timecard_ids IS NOT NULL
     AND array_length(NEW.covered_timecard_ids, 1) > 0
     AND NEW.status <> 'voided' THEN
    UPDATE timecard
       SET contractor_payment_id = NEW.id
     WHERE id = ANY(NEW.covered_timecard_ids)
       AND contractor_payment_id IS DISTINCT FROM NEW.id;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_contractor_payment_stamp_timecards ON public.contractor_payment;
CREATE TRIGGER trg_contractor_payment_stamp_timecards
  AFTER INSERT OR UPDATE OF covered_timecard_ids ON public.contractor_payment
  FOR EACH ROW EXECUTE FUNCTION public.tg_contractor_payment_stamp_timecards();

CREATE OR REPLACE FUNCTION public.tg_contractor_payment_release_timecards()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NEW.status = 'voided' AND COALESCE(OLD.status, '') <> 'voided' THEN
    UPDATE timecard
       SET contractor_payment_id = NULL
     WHERE contractor_payment_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_contractor_payment_release_timecards ON public.contractor_payment;
CREATE TRIGGER trg_contractor_payment_release_timecards
  AFTER UPDATE OF status ON public.contractor_payment
  FOR EACH ROW EXECUTE FUNCTION public.tg_contractor_payment_release_timecards();

CREATE OR REPLACE FUNCTION public.tg_timecard_paid_requires_payment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NEW.status IS DISTINCT FROM 'paid' OR NEW.contractor_payment_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF COALESCE(current_setting('app.allow_unbacked_paid', true), '') = 'on' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'paid' THEN
    IF OLD.contractor_payment_id IS NULL THEN
      RETURN NEW;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM contractor_payment cp
                    WHERE cp.id = OLD.contractor_payment_id
                      AND cp.status <> 'voided') THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'A timecard can only be marked paid by recording a payment. Use the Payments screen or record_contractor_payment().';
END;
$function$;

DROP TRIGGER IF EXISTS trg_timecard_paid_requires_payment ON public.timecard;
CREATE TRIGGER trg_timecard_paid_requires_payment
  BEFORE INSERT OR UPDATE ON public.timecard
  FOR EACH ROW EXECUTE FUNCTION public.tg_timecard_paid_requires_payment();

CREATE OR REPLACE FUNCTION public.payout_run_mark_paid(
  p_batch_id        uuid,
  p_entry_ids       uuid[],
  p_method          text,
  p_paid_date       date,
  p_reference       text DEFAULT NULL,
  p_payment_status  text DEFAULT 'sent',
  p_note            text DEFAULT NULL,
  p_bank_account_id uuid DEFAULT NULL,
  p_category_id     uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
declare
  b record; rec record;
  v_entries int := 0; v_timecards int := 0; v_n int;
  v_remaining int;
  v_one jsonb;
  v_pay_id uuid;
  v_warnings jsonb := '[]'::jsonb;
  v_checks jsonb := '[]'::jsonb;
begin
  perform public.assert_payout_run_access();

  select * into b from disbursement_batch where id = p_batch_id;
  if not found then raise exception 'Payout run not found'; end if;

  if public.payout_run_next_state(b.status) is distinct from 'paid' and b.status <> 'paid' then
    raise exception 'This payout run is %, so payments cannot be recorded against it - approve it first', b.status;
  end if;

  if p_entry_ids is null or array_length(p_entry_ids, 1) is null then
    raise exception 'No workers were selected to mark paid';
  end if;
  if p_method is null then
    raise exception 'A payment method is required';
  end if;
  if p_paid_date is null then
    raise exception 'A paid date is required';
  end if;

  select count(*) into v_n
  from disbursement_entry e
  where e.id = any(p_entry_ids) and e.batch_id = p_batch_id;
  if v_n <> array_length(p_entry_ids, 1) then
    raise exception 'Some selected entries do not belong to this payout run';
  end if;

  for rec in
    select e.id, e.staff_id, e.facility_id
    from disbursement_entry e
    where e.id = any(p_entry_ids) and e.batch_id = p_batch_id
    order by e.id
  loop
    v_one := public.mark_disbursement_entry_paid(
      rec.id, p_method, p_reference, p_paid_date,
      p_bank_account_id, p_category_id, p_note, coalesce(p_payment_status, 'sent'));

    v_pay_id := nullif(v_one->>'contractor_payment_id', '')::uuid;
    if v_pay_id is null then
      raise exception 'The payment for this worker was recorded without a ledger row, so their days cannot be settled. Nothing has been paid.';
    end if;

    v_entries := v_entries + 1;
    v_checks := v_checks || jsonb_build_object(
      'entry_id', rec.id,
      'check_register_id', v_one->>'check_register_id',
      'contractor_payment_id', v_one->>'contractor_payment_id',
      'reference', v_one->>'check_number');

    if jsonb_array_length(coalesce(v_one->'warnings', '[]'::jsonb)) > 0 then
      v_warnings := v_warnings || jsonb_build_object(
        'entry_id', rec.id,
        'worker', v_one->>'worker',
        'warnings', v_one->'warnings');
    end if;

    if rec.facility_id is not null then
      update timecard t
         set status = 'paid',
             disbursement_batch_id = p_batch_id,
             contractor_payment_id = v_pay_id
       where t.staff_id  = rec.staff_id
         and t.facility_id = rec.facility_id
         and t.work_date between b.period_start and b.period_end
         and t.status = 'approved'
         and coalesce(t.is_time_off, false) = false
         and coalesce(t.pay_code, 'regular') = 'regular';
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_timecards := v_timecards + v_n;
    end if;
  end loop;

  select count(*) into v_remaining
  from disbursement_entry e
  where e.batch_id = p_batch_id
    and coalesce(e.payment_status, 'pending') = 'pending';

  if v_remaining = 0 and b.status <> 'paid' then
    update disbursement_batch set status = 'paid' where id = p_batch_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'batch_id', p_batch_id,
    'entries_paid', v_entries,
    'timecards_settled', v_timecards,
    'entries_awaiting_payment', v_remaining,
    'status', case when v_remaining = 0 then 'paid' else b.status end,
    'payments', v_checks,
    'warnings', v_warnings);
end;
$function$;

REVOKE EXECUTE ON FUNCTION public.payout_run_mark_paid(uuid, uuid[], text, date, text, text, text, uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.payout_run_mark_paid(uuid, uuid[], text, date, text, text, text, uuid, uuid)
  TO authenticated, service_role;

CREATE OR REPLACE VIEW public.v_unbacked_paid_timecard AS
SELECT
  t.staff_id,
  btrim(COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, ''))  AS worker,
  COALESCE(s.payout_llc_override, f.llc_id)                             AS llc_id,
  COALESCE(l.dba_name, l.name)                                          AS llc_name,
  COALESCE(p.period_start, t.work_date)                                 AS period_start,
  COALESCE(p.period_end,   t.work_date)                                 AS period_end,
  t.id                                                                  AS timecard_id,
  t.work_date,
  t.facility_id,
  COALESCE(t.pay_days, 0)                                               AS pay_days,
  COALESCE(s.pay_rate, 0)                                               AS rate,
  s.payment_method,
  t.updated_at
FROM public.timecard t
JOIN public.facility f ON f.id = t.facility_id
JOIN public.staff    s ON s.id = t.staff_id
JOIN public.llc      l ON l.llc_id = COALESCE(s.payout_llc_override, f.llc_id)
LEFT JOIN LATERAL (
  SELECT pp.period_start, pp.period_end
    FROM public.pay_period pp
   WHERE t.work_date BETWEEN pp.period_start AND pp.period_end
   ORDER BY pp.period_start
   LIMIT 1
) p ON true
WHERE t.status = 'paid'
  AND t.contractor_payment_id IS NULL
  AND COALESCE(t.is_time_off, false) = false
  AND COALESCE(t.pay_code, 'regular') = 'regular';

REVOKE ALL ON public.v_unbacked_paid_timecard FROM public, anon, authenticated;

DROP FUNCTION IF EXISTS public.get_unbacked_paid_timecards(text, date);
CREATE FUNCTION public.get_unbacked_paid_timecards(
  p_llc_id       text DEFAULT NULL,
  p_period_start date DEFAULT NULL
) RETURNS TABLE (
  staff_id uuid, worker text, llc_id text, llc_name text,
  period_start date, period_end date,
  days_count int, days numeric, rate numeric, estimated numeric,
  marked_paid_on date, payment_method text, timecard_ids uuid[]
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT (public.can_run_payout() OR public.has_finance_access()) THEN
    RAISE EXCEPTION 'Not authorized to read unreconciled paid timecards';
  END IF;

  RETURN QUERY
  SELECT v.staff_id, max(v.worker), v.llc_id, max(v.llc_name),
         v.period_start, v.period_end,
         count(*)::int,
         sum(v.pay_days),
         max(v.rate),
         round(sum(v.pay_days * v.rate), 2),
         max(v.updated_at AT TIME ZONE 'America/Los_Angeles')::date,
         max(v.payment_method),
         array_agg(v.timecard_id ORDER BY v.work_date)
    FROM public.v_unbacked_paid_timecard v
   WHERE (p_llc_id       IS NULL OR v.llc_id = p_llc_id)
     AND (p_period_start IS NULL OR v.period_start = p_period_start)
   GROUP BY v.staff_id, v.llc_id, v.period_start, v.period_end
   ORDER BY round(sum(v.pay_days * v.rate), 2) DESC, max(v.worker);
END;
$function$;

DROP FUNCTION IF EXISTS public.revert_unbacked_paid_timecards(uuid[], text, boolean);
CREATE FUNCTION public.revert_unbacked_paid_timecards(
  p_timecard_ids uuid[],
  p_reason       text,
  p_dry_run      boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_reason   text;
  v_reverted int := 0;
  v_backed   int := 0;
  v_days     numeric := 0;
  v_actor    text;
  v_result   jsonb;
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to revert paid timecards';
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RETURN jsonb_build_object('ok', false,
      'error', 'A revert needs a typed reason - it is the only record of why these days went back to owed.');
  END IF;

  IF p_timecard_ids IS NULL OR array_length(p_timecard_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'No days were selected.');
  END IF;

  SELECT count(*) INTO v_backed
    FROM timecard
   WHERE id = ANY(p_timecard_ids) AND contractor_payment_id IS NOT NULL;
  IF v_backed > 0 THEN
    RETURN jsonb_build_object('ok', false,
      'error', format('%s of these days have a payment on record. Void that payment instead - reverting would leave the money unaccounted for.', v_backed));
  END IF;

  SELECT COALESCE(email, 'unknown') INTO v_actor
    FROM user_profile WHERE id = auth.uid();

  BEGIN
    UPDATE timecard
       SET status = 'approved',
           contractor_payment_id = NULL,
           notes = btrim(COALESCE(notes, '') || ' - REVERTED TO APPROVED '
                         || to_char((now() AT TIME ZONE 'America/Los_Angeles')::date, 'YYYY-MM-DD')
                         || ' by ' || COALESCE(v_actor, 'unknown') || ': ' || v_reason)
     WHERE id = ANY(p_timecard_ids)
       AND status = 'paid'
       AND contractor_payment_id IS NULL;
    GET DIAGNOSTICS v_reverted = ROW_COUNT;

    SELECT COALESCE(sum(COALESCE(pay_days, 0)), 0) INTO v_days
      FROM timecard WHERE id = ANY(p_timecard_ids);

    v_result := jsonb_build_object(
      'ok', true,
      'dry_run', p_dry_run,
      'days_reverted', v_reverted,
      'pay_days', v_days,
      'reason', v_reason,
      'selected', array_length(p_timecard_ids, 1));

    IF p_dry_run THEN
      RAISE EXCEPTION USING errcode = 'TCRV1', message = 'dry_run_rollback';
    END IF;
  EXCEPTION
    WHEN sqlstate 'TCRV1' THEN
      NULL;
  END;

  RETURN v_result;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_unbacked_paid_timecards(text, date) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.revert_unbacked_paid_timecards(uuid[], text, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_unbacked_paid_timecards(text, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revert_unbacked_paid_timecards(uuid[], text, boolean) TO authenticated;

DROP FUNCTION IF EXISTS public.check_unbacked_paid_timecards(boolean, boolean);
CREATE FUNCTION public.check_unbacked_paid_timecards(
  p_dry_run           boolean DEFAULT true,
  p_promote_warnings  boolean DEFAULT false
) RETURNS TABLE (
  staff_id uuid, worker text, llc_id text, llc_name text,
  period_start date, period_end date,
  days_count int, days numeric, rate numeric, estimated numeric,
  marked_paid_on date, severity text, age_days int
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  r       record;
  v_today date := (now() AT TIME ZONE 'America/Los_Angeles')::date;
BEGIN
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

REVOKE EXECUTE ON FUNCTION public.check_unbacked_paid_timecards(boolean, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.check_unbacked_paid_timecards(boolean, boolean) TO authenticated, service_role;

create extension if not exists pg_cron;

do $sched$
begin
  if exists (select 1 from cron.job where jobname = 'check-unbacked-paid-timecards') then
    perform cron.unschedule('check-unbacked-paid-timecards');
  end if;
  perform cron.schedule(
    'check-unbacked-paid-timecards',
    '40 15 * * *',
    $job$ select public.check_unbacked_paid_timecards(false, false); $job$
  );
end
$sched$;

notify pgrst, 'reload schema';
