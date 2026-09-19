-- get_outstanding_payouts exactly as pg_get_functiondef returned it from the
-- live database (ntkmjjfjlipdqxkykrtw) on 2026-09-19.
--
--   md5    7db1a6fe58bb3dcb2a03f9072bce7c61
--   length 6659
--
-- This is the text 20260919063500_payout_rate_resolution_shared_definition.sql
-- patches. It is copied in verbatim so a throwaway cluster patches the same
-- bytes production has: if a needle in that migration were transcribed wrongly,
-- its match-count assertion would RAISE here first, which is the point of
-- writing the harness this way round.
--
-- Applying that migration's two substitutions to this text yields a 6,988-char
-- definition whose output is IDENTICAL row for row — proved in 03_behaviour.sql
-- against a fingerprint taken in 02_before_migration.sql.
--
-- Do not tidy, reflow or "fix" anything below. A function body is bytes, not
-- source: one changed space and the harness refuses.
\set ON_ERROR_STOP on

CREATE OR REPLACE FUNCTION public.get_outstanding_payouts(p_llc_id text DEFAULT NULL::text, p_staff_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(staff_id uuid, worker text, llc_id text, llc_name text, period_start date, period_end date, days numeric, rate numeric, gross numeric, unapplied_adjustments numeric, open_loan_installment numeric, est_net numeric, payment_method text, ach_status text, days_unsettled integer, worked_at text, unsettled_dates date[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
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
-- THE "DO NOT PAY YET" SIGNAL. One definition, shared with
-- get_period_payout_preview: public.payout_unsettled_days. A day is unsettled
-- when it is scheduled with no approved/paid timecard behind it, OR when a
-- timecard exists for it that is neither approved nor paid -- whether or not a
-- schedule row still stands behind that card. Counted per (home, date) so a
-- two-slot day is one day. Not limited to days already passed: a period is not
-- payable until it is over.
unsettled AS (
  SELECT u.staff_id, u.llc_id, p.period_start, p.period_end,
         count(DISTINCT (u.facility_id, u.service_date))::int AS n,
         array_agg(DISTINCT u.service_date ORDER BY u.service_date) AS dates
    FROM periods p
    CROSS JOIN LATERAL public.payout_unsettled_days(p.period_start, p.period_end) u
   GROUP BY u.staff_id, u.llc_id, p.period_start, p.period_end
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

REVOKE EXECUTE ON FUNCTION public.get_outstanding_payouts(text, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_outstanding_payouts(text, uuid) TO authenticated, service_role;
