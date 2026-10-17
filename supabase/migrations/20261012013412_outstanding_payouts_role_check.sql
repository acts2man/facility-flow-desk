-- Two payroll-tier gates, bundled with Troy's approval. Each part is
-- independent; neither touches the other's function.
--
--   Part 1: get_outstanding_payouts returns rows only to the payroll tier.
--   Part 2: the worker-advance write gate (assert_loan_write_access) moves
--           from has_finance_access() to the payroll tier.
--
-- The payroll tier is public.can_run_payout():
-- _has_functional_role(ARRAY['app_manager','executive_director','office_manager']).
--
-- ═══ PART 1: get_outstanding_payouts ═══════════════════════════════════════
--
-- Decision (Troy): only app_manager, executive_director and office_manager may
-- see outstanding payouts (every worker's pay rate, gross, unapplied
-- adjustments and open advance deduction). That is exactly
-- public.can_run_payout()
-- (_has_functional_role(ARRAY['app_manager','executive_director','office_manager'])),
-- the same check 20261012010553_rls_staff_loan_advances put on the three loan
-- read functions.
--
-- Before (read from live 2026-10-12): get_outstanding_payouts(text, uuid) is
-- LANGUAGE sql, STABLE SECURITY DEFINER (owner postgres),
-- SET search_path TO 'public', EXECUTE granted to postgres, authenticated and
-- service_role, and no role check. Any signed-in login got every row.
--
-- After: the live body with ONE change: the outer WHERE now starts with
-- (select public.can_run_payout()). A caller outside the tier gets zero rows,
-- the same way get_loans_overview refuses. Signature, return columns,
-- volatility, SECURITY DEFINER, search_path and every other line are the live
-- text unchanged. CREATE OR REPLACE keeps the owner and the grants, and this
-- file has no GRANT or REVOKE.
--
-- Callers (checked 2026-10-12):
--   * src/lib/paymentsData.js getOutstandingPayouts(), the Payments page and
--     the record-payment dialog, behind the payroll tier in the UI.
--   * No other SQL function calls it (pg_proc: only comments in
--     get_period_payout_preview mention the name), no view, no cron job.
--   * No deployed edge function calls it (all 39 deployed functions checked).
--   So there is no service-role or no-user caller, and no bypass for one.
--   Note: called with no signed-in user (auth.uid() null, e.g. a service_role
--   key) it now returns zero rows.
--
-- ─── ROLLBACK (Part 1) ─────────────────────────────────────────────────────
-- Run the block below. It is the live definition from before this migration,
-- byte for byte (pg_get_functiondef md5 0b7c9b97f83612e5eb6170a4f3b7bf53,
-- 6988 chars). The same text, uncommented, is
-- supabase/tests/outstanding_payouts_role/00_live_get_outstanding_payouts.sql.
--
-- CREATE OR REPLACE FUNCTION public.get_outstanding_payouts(p_llc_id text DEFAULT NULL::text, p_staff_id uuid DEFAULT NULL::uuid)
--  RETURNS TABLE(staff_id uuid, worker text, llc_id text, llc_name text, period_start date, period_end date, days numeric, rate numeric, gross numeric, unapplied_adjustments numeric, open_loan_installment numeric, est_net numeric, payment_method text, ach_status text, days_unsettled integer, worked_at text, unsettled_dates date[])
--  LANGUAGE sql
--  STABLE SECURITY DEFINER
--  SET search_path TO 'public'
-- AS $function$
-- WITH periods AS (
--   SELECT pp.period_start, pp.period_end
--     FROM pay_period pp
--    WHERE pp.period_start >= DATE '2026-06-27'
--      AND pp.period_start <= (now() AT TIME ZONE 'America/Los_Angeles')::date
-- ),
-- -- THE PAY RATE. One definition, shared with get_period_payout_preview:
-- -- public.payout_rate_at_home. EXACTLY ONE ROW per (worker, home), for every
-- -- worker and every home -- the aggregation that used to sit here is inside the
-- -- function now, so nothing here can fan out the day count on the duplicate
-- -- active role-assignment rows live data carries, and the fallback to
-- -- staff.pay_rate is resolved there too rather than restated below.
-- rate_at_home AS (
--   SELECT r.staff_id, r.facility_id, r.pay_rate
--     FROM public.payout_rate_at_home() r
-- ),
-- tc AS (
--   SELECT t.staff_id,
--          COALESCE(st.payout_llc_override, f.llc_id) AS llc_id,
--          p.period_start, p.period_end,
--          t.pay_days,
--          COALESCE(NULLIF(btrim(f.display_name), ''), f.name) AS home,
--          r.pay_rate AS eff_rate
--     FROM timecard t
--     JOIN facility f  ON f.id  = t.facility_id
--     JOIN staff st    ON st.id = t.staff_id
--     JOIN periods p   ON t.work_date BETWEEN p.period_start AND p.period_end
--     LEFT JOIN rate_at_home r ON r.staff_id = t.staff_id AND r.facility_id = t.facility_id
--    WHERE t.status = 'approved'
--      AND COALESCE(t.is_time_off, false) = false
--      AND COALESCE(t.pay_code, 'regular') = 'regular'
-- ),
-- earned AS (
--   SELECT tc.staff_id, tc.llc_id, tc.period_start, tc.period_end,
--          SUM(tc.pay_days)                                  AS days,
--          SUM(tc.pay_days * tc.eff_rate)                    AS gross,
--          count(DISTINCT tc.eff_rate)                       AS rate_variants,
--          min(tc.eff_rate)                                  AS one_rate,
--          string_agg(DISTINCT tc.home, ', ' ORDER BY tc.home) AS worked_at
--     FROM tc
--    GROUP BY tc.staff_id, tc.llc_id, tc.period_start, tc.period_end
-- ),
-- adj AS (
--   SELECT a.staff_id, a.llc_id, a.period_start, a.period_end,
--          SUM(CASE WHEN a.adjustment_type = 'deduction'
--                   THEN -abs(a.amount) ELSE abs(a.amount) END) AS amt
--     FROM staff_payroll_adjustment a
--     JOIN periods p ON p.period_start = a.period_start AND p.period_end = a.period_end
--    WHERE NOT a.applied
--    GROUP BY a.staff_id, a.llc_id, a.period_start, a.period_end
-- ),
-- base AS (
--   SELECT e.staff_id, e.llc_id, e.period_start, e.period_end FROM earned e
--   UNION
--   SELECT a.staff_id, a.llc_id, a.period_start, a.period_end FROM adj a
-- ),
-- primary_llc AS (
--   SELECT DISTINCT ON (b.staff_id, b.period_start)
--          b.staff_id, b.period_start, b.period_end, b.llc_id
--     FROM base b
--     LEFT JOIN earned e ON e.staff_id = b.staff_id AND e.llc_id = b.llc_id
--                       AND e.period_start = b.period_start
--    ORDER BY b.staff_id, b.period_start, COALESCE(e.days, 0) DESC, b.llc_id
-- ),
-- loan_open AS (
--   SELECT l.id AS loan_id, l.staff_id, l.llc_id AS lending_llc,
--          p.period_start, p.period_end, l.installment_amount
--     FROM staff_loan l
--     CROSS JOIN periods p
--    WHERE l.status = 'active'
--      AND l.balance_remaining > 0
--      AND NOT EXISTS (SELECT 1 FROM staff_loan_installment i
--                       WHERE i.loan_id = l.id
--                         AND i.period_start = p.period_start
--                         AND i.period_end = p.period_end)
-- ),
-- loan AS (
--   SELECT x.staff_id,
--          COALESCE(m.llc_id, pr.llc_id) AS llc_id,
--          x.period_start, x.period_end,
--          SUM(x.installment_amount) AS amt
--     FROM loan_open x
--     LEFT JOIN base m        ON m.staff_id = x.staff_id AND m.llc_id = x.lending_llc
--                            AND m.period_start = x.period_start
--     LEFT JOIN primary_llc pr ON pr.staff_id = x.staff_id AND pr.period_start = x.period_start
--    WHERE COALESCE(m.llc_id, pr.llc_id) IS NOT NULL
--    GROUP BY x.staff_id, COALESCE(m.llc_id, pr.llc_id), x.period_start, x.period_end
-- ),
-- -- THE "DO NOT PAY YET" SIGNAL. One definition, shared with
-- -- get_period_payout_preview: public.payout_unsettled_days. A day is unsettled
-- -- when it is scheduled with no approved/paid timecard behind it, OR when a
-- -- timecard exists for it that is neither approved nor paid -- whether or not a
-- -- schedule row still stands behind that card. Counted per (home, date) so a
-- -- two-slot day is one day. Not limited to days already passed: a period is not
-- -- payable until it is over.
-- unsettled AS (
--   SELECT u.staff_id, u.llc_id, p.period_start, p.period_end,
--          count(DISTINCT (u.facility_id, u.service_date))::int AS n,
--          array_agg(DISTINCT u.service_date ORDER BY u.service_date) AS dates
--     FROM periods p
--     CROSS JOIN LATERAL public.payout_unsettled_days(p.period_start, p.period_end) u
--    GROUP BY u.staff_id, u.llc_id, p.period_start, p.period_end
-- )
-- SELECT b.staff_id,
--        btrim(COALESCE(st.first_name, '') || ' ' || COALESCE(st.last_name, '')) AS worker,
--        b.llc_id,
--        public.payout_llc_label(b.llc_id) AS llc_name,
--        b.period_start,
--        b.period_end,
--        COALESCE(e.days, 0) AS days,
--        CASE WHEN e.rate_variants = 1 THEN e.one_rate
--             WHEN COALESCE(e.days, 0) > 0 THEN round(e.gross / e.days, 2) END AS rate,
--        COALESCE(e.gross, 0) AS gross,
--        COALESCE(a.amt, 0) AS unapplied_adjustments,
--        COALESCE(l.amt, 0) AS open_loan_installment,
--        COALESCE(e.gross, 0) + COALESCE(a.amt, 0) - COALESCE(l.amt, 0) AS est_net,
--        st.payment_method,
--        ach.status AS ach_status,
--        COALESCE(u.n, 0) AS days_unsettled,
--        e.worked_at,
--        u.dates AS unsettled_dates
--   FROM base b
--   JOIN staff st ON st.id = b.staff_id
--   LEFT JOIN earned e ON e.staff_id = b.staff_id AND e.llc_id = b.llc_id
--                     AND e.period_start = b.period_start
--   LEFT JOIN adj a    ON a.staff_id = b.staff_id AND a.llc_id = b.llc_id
--                     AND a.period_start = b.period_start
--   LEFT JOIN loan l   ON l.staff_id = b.staff_id AND l.llc_id = b.llc_id
--                     AND l.period_start = b.period_start
--   LEFT JOIN unsettled u ON u.staff_id = b.staff_id AND u.llc_id = b.llc_id
--                        AND u.period_start = b.period_start
--   LEFT JOIN staff_llc_ach_enrollment ach ON ach.staff_id = b.staff_id
--                                         AND ach.llc_id = b.llc_id
--  WHERE (p_llc_id   IS NULL OR b.llc_id   = p_llc_id)
--    AND (p_staff_id IS NULL OR b.staff_id = p_staff_id)
--  ORDER BY b.period_start DESC, public.payout_llc_label(b.llc_id), worker;
-- $function$;
-- ───────────────────────────────────────────────────────────────────────────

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
-- THE PAY RATE. One definition, shared with get_period_payout_preview:
-- public.payout_rate_at_home. EXACTLY ONE ROW per (worker, home), for every
-- worker and every home -- the aggregation that used to sit here is inside the
-- function now, so nothing here can fan out the day count on the duplicate
-- active role-assignment rows live data carries, and the fallback to
-- staff.pay_rate is resolved there too rather than restated below.
rate_at_home AS (
  SELECT r.staff_id, r.facility_id, r.pay_rate
    FROM public.payout_rate_at_home() r
),
tc AS (
  SELECT t.staff_id,
         COALESCE(st.payout_llc_override, f.llc_id) AS llc_id,
         p.period_start, p.period_end,
         t.pay_days,
         COALESCE(NULLIF(btrim(f.display_name), ''), f.name) AS home,
         r.pay_rate AS eff_rate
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
 WHERE (select public.can_run_payout())
   AND (p_llc_id   IS NULL OR b.llc_id   = p_llc_id)
   AND (p_staff_id IS NULL OR b.staff_id = p_staff_id)
 ORDER BY b.period_start DESC, public.payout_llc_label(b.llc_id), worker;
$function$;

-- ═══ PART 2: advances write gate (assert_loan_write_access) ════════════════
--
-- Decision (Troy): creating, pausing, resuming, changing the installment of,
-- recording a cash payment on, or writing off a worker advance is limited to
-- app_manager, executive_director and office_manager: can_run_payout().
--
-- Before (read from live 2026-10-12): assert_loan_write_access() is plpgsql,
-- STABLE, SECURITY INVOKER, SET search_path TO 'public', and refuses (42501,
-- 'Not authorized to change worker loans') unless has_finance_access():
-- an active platform admin, the accounting department, or an active
-- finance_access_grant. That let an accounting_manager and a
-- resident_services_coordinator (by department / admin flag) write advances.
--
-- After: same signature, language, volatility, search_path, message and
-- errcode; only the condition changes to can_run_payout(). has_finance_access()
-- is NOT changed; other features use it.
--
-- Effect: accounting_manager and resident_services_coordinator logins (and
-- anyone else outside the tier who passed has_finance_access) can no longer
-- create, pause, resume, change, pay or write off advances.
--
-- Callers (checked 2026-10-12): exactly six, all SECURITY DEFINER writers that
-- `perform public.assert_loan_write_access()` first: staff_loan_create,
-- staff_loan_pause, staff_loan_resume, staff_loan_set_installment,
-- staff_loan_record_cash_payment, staff_loan_write_off (pg_proc). No view,
-- trigger or cron job references it. In the repo the six are called only from
-- src/lib/loansData.js (signed-in user).
--
-- ─── ROLLBACK (Part 2) ─────────────────────────────────────────────────────
-- The live definition from before this migration, byte for byte
-- (pg_get_functiondef md5 c9cf5c4c99ebe08d60b99895564ec81a, 303 chars):
--
-- CREATE OR REPLACE FUNCTION public.assert_loan_write_access()
--  RETURNS void
--  LANGUAGE plpgsql
--  STABLE
--  SET search_path TO 'public'
-- AS $function$
-- begin
--   if not public.has_finance_access() then
--     raise exception 'Not authorized to change worker loans' using errcode = '42501';
--   end if;
-- end;
-- $function$
-- ───────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.assert_loan_write_access()
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to change worker loans' using errcode = '42501';
  end if;
end;
$function$;
