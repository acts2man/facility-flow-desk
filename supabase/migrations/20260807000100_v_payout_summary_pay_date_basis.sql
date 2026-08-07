-- v_payout_summary, revision 2. Two changes to class A (the disbursement
-- ledger); class B (cash allocations) is unchanged.
--
-- 1. YEAR BASIS -> the date PAID, not the period worked.
--    A 1099 total has to land in the year the money went out. The old view used
--    disbursement_batch.period_end, which puts a late-December period in the
--    wrong year: the period ending 2025-12-26 was paid 2026-01-02.
--
--    disbursement_batch has no FK to pay_period, so the join key is
--    (period_start, period_end). Only 305 of 703 batches (24 of 57 distinct
--    periods) join — the rest predate the pay_period table. For those we fall
--    back to period_end + 7, which is not a guess: pay_date - period_end = 7
--    for ALL 54 pay_period rows, with zero variance, so the fallback reproduces
--    the real rule. (period_start, period_end) is unique in pay_period, so this
--    LEFT JOIN cannot fan out rows.
--
--    Verified against both year-straddling periods, one on each code path:
--      period_end 2025-12-26 -> pay_period pay_date 2026-01-02: 2025 -> 2026
--                               (67 entries, $91,225.92)
--      period_end 2024-12-27 -> fallback     2025-01-03: 2024 -> 2025
--                               (69 entries, $84,254.00)
--
-- 2. PAYOUT TYPE -> resolved per staff member via staff.default_payout_type,
--    instead of hardcoding '1099' for everyone. Every disbursement_entry has a
--    staff row, so this resolves for 100% of class A. COALESCE to '1099' covers
--    a future staff row created before the column is set.
CREATE OR REPLACE VIEW public.v_payout_summary
WITH (security_invoker = on) AS
WITH cash AS (
  SELECT pa.recipient_name,
         pa.payout_type,
         pa.payout_class,
         EXTRACT(YEAR FROM p.payment_date)::int AS calendar_year,
         pa.amount
    FROM public.payment_allocation pa
    JOIN public.accounting_payment p ON p.id = pa.payment_id
   WHERE COALESCE(p.is_soft_deleted, false) = false
     AND COALESCE(p.cash_not_deposited, false) = true
     AND p.payment_date IS NOT NULL
),
disb AS (
  SELECT COALESCE(
           NULLIF(btrim(de.staff_name), ''),
           NULLIF(btrim(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')), '')
         ) AS recipient_name,
         COALESCE(s.default_payout_type, '1099') AS payout_type,
         COALESCE(de.payout_class, 'A') AS payout_class,
         EXTRACT(YEAR FROM COALESCE(pp.pay_date, db.period_end + 7))::int AS calendar_year,
         de.net_disbursement AS amount
    FROM public.disbursement_entry de
    JOIN public.disbursement_batch db ON db.id = de.batch_id
    LEFT JOIN public.pay_period pp
           ON pp.period_start = db.period_start
          AND pp.period_end   = db.period_end
    LEFT JOIN public.staff s ON s.id = de.staff_id
   WHERE COALESCE(db.status, '') <> 'draft'
     AND db.period_end IS NOT NULL
)
SELECT u.recipient_name,
       u.payout_type,
       u.payout_class,
       u.calendar_year,
       count(*)::bigint          AS payout_count,
       round(sum(u.amount), 2)   AS total_amount
  FROM (SELECT * FROM cash UNION ALL SELECT * FROM disb) u
 WHERE u.recipient_name IS NOT NULL
 GROUP BY u.recipient_name, u.payout_type, u.payout_class, u.calendar_year;

COMMENT ON VIEW public.v_payout_summary IS
  'Year-end payout rollup by recipient. Class A = disbursement_entry (staff payout ledger; year from pay_period.pay_date, falling back to batch period_end + 7 for periods predating pay_period; payout_type from staff.default_payout_type; draft batches excluded). Class B = payment_allocation cash splits (year from payment_date).';

GRANT SELECT ON public.v_payout_summary TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
