-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE FUNCTION public.void_contractor_payment(
  p_payment_id uuid,
  p_reason     text,
  p_dry_run    boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_pay          contractor_payment%ROWTYPE;
  v_reason       text;
  v_tc_reverted  int := 0;
  v_adj_unapplied int := 0;
  v_inst_amount  numeric;
  v_inst_removed boolean := false;
  v_result       jsonb;
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to void contractor payments';
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RETURN jsonb_build_object('ok', false,
      'error', 'A void needs a typed reason — it is the only record of why the money moved back.');
  END IF;

  SELECT * INTO v_pay FROM contractor_payment WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That payment no longer exists.');
  END IF;
  IF v_pay.status = 'voided' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That payment is already voided.');
  END IF;

  BEGIN
  IF v_pay.check_register_id IS NOT NULL THEN
    UPDATE check_register
       SET status        = 'void',
           voided_at     = now(),
           voided_reason = v_reason
     WHERE id = v_pay.check_register_id
       AND status <> 'void';
  END IF;

  UPDATE contractor_payment
     SET status = 'voided',
         notes  = btrim(COALESCE(notes, '') || ' — VOIDED: ' || v_reason)
   WHERE id = p_payment_id
     AND status <> 'voided';

  IF v_pay.covered_timecard_ids IS NOT NULL THEN
    UPDATE timecard SET status = 'approved'
     WHERE id = ANY(v_pay.covered_timecard_ids) AND status = 'paid';
    GET DIAGNOSTICS v_tc_reverted = ROW_COUNT;
  END IF;

  IF v_pay.applied_adjustment_ids IS NOT NULL THEN
    UPDATE staff_payroll_adjustment
       SET applied = false, applied_at = NULL
     WHERE id = ANY(v_pay.applied_adjustment_ids) AND applied;
    GET DIAGNOSTICS v_adj_unapplied = ROW_COUNT;
  END IF;

  IF v_pay.loan_installment_id IS NOT NULL THEN
    DELETE FROM staff_loan_installment
     WHERE id = v_pay.loan_installment_id
     RETURNING amount INTO v_inst_amount;
    IF v_inst_amount IS NOT NULL THEN
      v_inst_removed := true;
      UPDATE staff_loan
         SET balance_remaining = balance_remaining + v_inst_amount,
             installments_paid = GREATEST(installments_paid - 1, 0),
             status = CASE WHEN status = 'paid_off' THEN 'active' ELSE status END,
             updated_at = now()
       WHERE id = v_pay.loan_id;
    END IF;
  END IF;

    v_result := jsonb_build_object(
      'ok', true,
      'dry_run', p_dry_run,
      'action', CASE WHEN p_dry_run THEN 'would void' ELSE 'voided' END,
      'payment_id', p_payment_id,
      'check_register_id', v_pay.check_register_id,
      'reason', v_reason,
      'net_reversed', v_pay.net_amount,
      'timecards_reverted', v_tc_reverted,
      'adjustments_unapplied', v_adj_unapplied,
      'loan_installment_reversed', v_inst_removed,
      'loan_amount_restored', COALESCE(v_inst_amount, 0));

    IF p_dry_run THEN
      RAISE EXCEPTION USING errcode = 'PAYUI', message = 'dry_run_rollback';
    END IF;
  EXCEPTION
    WHEN sqlstate 'PAYUI' THEN
      NULL;
  END;

  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.get_outstanding_payouts(
  p_llc_id   text DEFAULT NULL,
  p_staff_id uuid DEFAULT NULL
) RETURNS TABLE (
  staff_id              uuid,
  worker                text,
  llc_id                text,
  llc_name              text,
  period_start          date,
  period_end            date,
  days                  numeric,
  rate                  numeric,
  gross                 numeric,
  unapplied_adjustments numeric,
  open_loan_installment numeric,
  est_net               numeric,
  payment_method        text,
  ach_status            text,
  days_unsettled        int,
  worked_at             text,
  unsettled_dates       date[]
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
WITH periods AS (
  SELECT pp.period_start, pp.period_end
    FROM pay_period pp
   WHERE pp.period_start >= DATE '2026-06-27'
     AND pp.period_start <= (now() AT TIME ZONE 'America/Los_Angeles')::date
),
rate_at_home AS (
  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate
    FROM staff_role_assignment sra
   WHERE sra.status = 'active'
   GROUP BY sra.staff_id, sra.facility_id
),
tc AS (
  SELECT t.staff_id,
         COALESCE(st.payout_llc_override, f.llc_id) AS llc_id,
         p.period_start, p.period_end,
         t.pay_days,
         COALESCE(NULLIF(btrim(f.display_name), ''), f.name) AS home,
         COALESCE(r.pay_rate, st.pay_rate) AS eff_rate
    FROM timecard t
    JOIN facility f  ON f.id  = t.facility_id
    JOIN staff st    ON st.id = t.staff_id
    JOIN periods p   ON t.work_date BETWEEN p.period_start AND p.period_end
    LEFT JOIN rate_at_home r ON r.staff_id = t.staff_id AND r.facility_id = t.facility_id
   WHERE t.status = 'approved'
     AND COALESCE(t.is_time_off, false) = false
     AND COALESCE(t.pay_code, 'regular') = 'regular'
),
earned AS (
  SELECT tc.staff_id, tc.llc_id, tc.period_start, tc.period_end,
         SUM(tc.pay_days)                                  AS days,
         SUM(tc.pay_days * tc.eff_rate)                    AS gross,
         count(DISTINCT tc.eff_rate)                       AS rate_variants,
         min(tc.eff_rate)                                  AS one_rate,
         string_agg(DISTINCT tc.home, ', ' ORDER BY tc.home) AS worked_at
    FROM tc
   GROUP BY tc.staff_id, tc.llc_id, tc.period_start, tc.period_end
),
adj AS (
  SELECT a.staff_id, a.llc_id, a.period_start, a.period_end,
         SUM(CASE WHEN a.adjustment_type = 'deduction'
                  THEN -abs(a.amount) ELSE abs(a.amount) END) AS amt
    FROM staff_payroll_adjustment a
    JOIN periods p ON p.period_start = a.period_start AND p.period_end = a.period_end
   WHERE NOT a.applied
   GROUP BY a.staff_id, a.llc_id, a.period_start, a.period_end
),
base AS (
  SELECT e.staff_id, e.llc_id, e.period_start, e.period_end FROM earned e
  UNION
  SELECT a.staff_id, a.llc_id, a.period_start, a.period_end FROM adj a
),
primary_llc AS (
  SELECT DISTINCT ON (b.staff_id, b.period_start)
         b.staff_id, b.period_start, b.period_end, b.llc_id
    FROM base b
    LEFT JOIN earned e ON e.staff_id = b.staff_id AND e.llc_id = b.llc_id
                      AND e.period_start = b.period_start
   ORDER BY b.staff_id, b.period_start, COALESCE(e.days, 0) DESC, b.llc_id
),
loan_open AS (
  SELECT l.id AS loan_id, l.staff_id, l.llc_id AS lending_llc,
         p.period_start, p.period_end, l.installment_amount
    FROM staff_loan l
    CROSS JOIN periods p
   WHERE l.status = 'active'
     AND l.balance_remaining > 0
     AND NOT EXISTS (SELECT 1 FROM staff_loan_installment i
                      WHERE i.loan_id = l.id
                        AND i.period_start = p.period_start
                        AND i.period_end = p.period_end)
),
loan AS (
  SELECT x.staff_id,
         COALESCE(m.llc_id, pr.llc_id) AS llc_id,
         x.period_start, x.period_end,
         SUM(x.installment_amount) AS amt
    FROM loan_open x
    LEFT JOIN base m        ON m.staff_id = x.staff_id AND m.llc_id = x.lending_llc
                           AND m.period_start = x.period_start
    LEFT JOIN primary_llc pr ON pr.staff_id = x.staff_id AND pr.period_start = x.period_start
   WHERE COALESCE(m.llc_id, pr.llc_id) IS NOT NULL
   GROUP BY x.staff_id, COALESCE(m.llc_id, pr.llc_id), x.period_start, x.period_end
),
unsettled AS (
  SELECT sa.staff_id,
         COALESCE(st.payout_llc_override, f.llc_id) AS llc_id,
         p.period_start, p.period_end,
         count(DISTINCT (sa.facility_id, sa.service_date))::int AS n,
         array_agg(DISTINCT sa.service_date ORDER BY sa.service_date) AS dates
    FROM schedule_assignment sa
    JOIN facility f ON f.id = sa.facility_id
    JOIN staff st   ON st.id = sa.staff_id
    JOIN periods p  ON sa.service_date BETWEEN p.period_start AND p.period_end
   WHERE sa.staff_id IS NOT NULL
     AND sa.status <> 'cancelled'
     AND NOT EXISTS (
           SELECT 1 FROM timecard t
            WHERE t.staff_id = sa.staff_id
              AND t.facility_id = sa.facility_id
              AND t.work_date = sa.service_date
              AND t.status IN ('approved','paid'))
   GROUP BY sa.staff_id, COALESCE(st.payout_llc_override, f.llc_id),
            p.period_start, p.period_end
)
SELECT b.staff_id,
       btrim(COALESCE(st.first_name, '') || ' ' || COALESCE(st.last_name, '')) AS worker,
       b.llc_id,
       public.payout_llc_label(b.llc_id) AS llc_name,
       b.period_start,
       b.period_end,
       COALESCE(e.days, 0) AS days,
       CASE WHEN e.rate_variants = 1 THEN e.one_rate
            WHEN COALESCE(e.days, 0) > 0 THEN round(e.gross / e.days, 2) END AS rate,
       COALESCE(e.gross, 0) AS gross,
       COALESCE(a.amt, 0) AS unapplied_adjustments,
       COALESCE(l.amt, 0) AS open_loan_installment,
       COALESCE(e.gross, 0) + COALESCE(a.amt, 0) - COALESCE(l.amt, 0) AS est_net,
       st.payment_method,
       ach.status AS ach_status,
       COALESCE(u.n, 0) AS days_unsettled,
       e.worked_at,
       u.dates AS unsettled_dates
  FROM base b
  JOIN staff st ON st.id = b.staff_id
  LEFT JOIN earned e ON e.staff_id = b.staff_id AND e.llc_id = b.llc_id
                    AND e.period_start = b.period_start
  LEFT JOIN adj a    ON a.staff_id = b.staff_id AND a.llc_id = b.llc_id
                    AND a.period_start = b.period_start
  LEFT JOIN loan l   ON l.staff_id = b.staff_id AND l.llc_id = b.llc_id
                    AND l.period_start = b.period_start
  LEFT JOIN unsettled u ON u.staff_id = b.staff_id AND u.llc_id = b.llc_id
                       AND u.period_start = b.period_start
  LEFT JOIN staff_llc_ach_enrollment ach ON ach.staff_id = b.staff_id
                                        AND ach.llc_id = b.llc_id
 WHERE (p_llc_id   IS NULL OR b.llc_id   = p_llc_id)
   AND (p_staff_id IS NULL OR b.staff_id = p_staff_id)
 ORDER BY b.period_start DESC, public.payout_llc_label(b.llc_id), worker;
$function$;

CREATE OR REPLACE FUNCTION public.get_contractor_payments(
  p_staff_id     uuid    DEFAULT NULL,
  p_llc_id       text    DEFAULT NULL,
  p_period_start date    DEFAULT NULL,
  p_period_end   date    DEFAULT NULL,
  p_include_voided boolean DEFAULT true,
  p_limit        int     DEFAULT 500
) RETURNS TABLE (
  id uuid, staff_id uuid, worker text, llc_id text, llc_name text,
  facility_name text, period_start date, period_end date, pay_date date,
  method text, reference text, days numeric, rate numeric, gross numeric,
  adjustments_total numeric, loan_deduction numeric, net_amount numeric,
  payment_type text, taxable_1099 boolean, status text, source text,
  notes text, entered_by text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT (public.can_run_payout() OR public.has_finance_access()) THEN
    RAISE EXCEPTION 'Not authorized to read contractor payments';
  END IF;

  RETURN QUERY
  SELECT cp.id, cp.staff_id,
         btrim(COALESCE(st.first_name, '') || ' ' || COALESCE(st.last_name, '')),
         cp.llc_id, public.payout_llc_label(cp.llc_id), f.name,
         cp.period_start, cp.period_end, cp.pay_date, cp.method, cp.reference,
         cp.days, cp.rate, cp.gross, cp.adjustments_total, cp.loan_deduction,
         cp.net_amount, cp.payment_type, cp.taxable_1099, cp.status, cp.source,
         cp.notes, cp.entered_by
    FROM contractor_payment cp
    LEFT JOIN staff st   ON st.id = cp.staff_id
    LEFT JOIN facility f ON f.id = cp.facility_id
   WHERE (p_staff_id     IS NULL OR cp.staff_id = p_staff_id)
     AND (p_llc_id       IS NULL OR cp.llc_id = p_llc_id)
     AND (p_period_start IS NULL OR cp.period_start = p_period_start)
     AND (p_period_end   IS NULL OR cp.period_end = p_period_end)
     AND (p_include_voided OR cp.status <> 'voided')
   ORDER BY cp.pay_date DESC, cp.created_at DESC
   LIMIT GREATEST(COALESCE(p_limit, 500), 1);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.record_contractor_payment(uuid, text, date, date, date, text, text, uuid, numeric, uuid[], uuid, numeric, text, text, text, boolean, boolean) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.void_contractor_payment(uuid, text, boolean) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.get_outstanding_payouts(text, uuid) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.get_contractor_payments(uuid, text, date, date, boolean, int) FROM public, anon;

GRANT EXECUTE ON FUNCTION public.record_contractor_payment(uuid, text, date, date, date, text, text, uuid, numeric, uuid[], uuid, numeric, text, text, text, boolean, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.void_contractor_payment(uuid, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_outstanding_payouts(text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_contractor_payments(uuid, text, date, date, boolean, int) TO authenticated;

NOTIFY pgrst, 'reload schema';
