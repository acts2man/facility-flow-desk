-- ── 4 of 5 — v_payout_summary, revision 3: PNI cash splits count too ────────
--
-- Revision 2 (20260807000100) reads class B through
--   FROM payment_allocation pa JOIN accounting_payment p ON p.id = pa.payment_id
-- which is an INNER join on payment_id. A PNI split has payment_id NULL, so it
-- joins to nothing and is silently dropped: without this migration, Mark's and
-- Javier's halves of a cash-not-deposited PNI deposit would never reach the
-- owner-draw / 1099 totals. This adds the second source.
--
-- THE PAYMENT AND DISBURSEMENT CTEs BELOW ARE REPRODUCED VERBATIM FROM
-- REVISION 2 (checked against pg_get_viewdef on project ntkmjjfjlipdqxkykrtw,
-- read 2026-08-24). No payment-side or class-A number changes. The `cash`
-- inner join already excludes PNI rows by construction, so there is no risk of
-- double counting: a payment_allocation row reaches exactly one of the two cash
-- CTEs, enforced at the table by payment_allocation_one_parent_check.
--
-- WHAT IS NEW
--   1. cash_pni — the pni_transaction_id path. Liveness guards are the same set
--      apply_cash_allocation_pni(), the reconcile RPC and isLivePniDeposit() use
--      (deposit, not voided/deleted/written off), so the view agrees with the
--      write path about which deposits are real.
--   2. A trailing `source` column: 'payment' | 'pni' | 'disbursement'. Appended
--      LAST so CREATE OR REPLACE VIEW accepts it (existing columns keep their
--      names, types and order). It joins the GROUP BY, which cannot move any
--      existing number: class B was already only cash and class A already only
--      disbursements, so no pre-existing group mixed sources — the payment and
--      disbursement rows come out byte-identical, with PNI arriving as its own
--      rows. /payout-summary sums per recipient across rows, so its per-person
--      class A / class B columns are unchanged for everyone who has no PNI cash.
--
-- YEAR BASIS for PNI is transaction_date — the date the deposit happened, the
-- same "when did the money move" question payment_date answers for the payment
-- half. It is a date column, so there is no UTC-rollover exposure (CLAUDE.md §3.10).

CREATE OR REPLACE VIEW public.v_payout_summary
WITH (security_invoker = on) AS
WITH cash AS (
  SELECT pa.recipient_name,
         pa.payout_type,
         pa.payout_class,
         EXTRACT(YEAR FROM p.payment_date)::int AS calendar_year,
         pa.amount,
         'payment'::text AS source
    FROM public.payment_allocation pa
    JOIN public.accounting_payment p ON p.id = pa.payment_id
   WHERE COALESCE(p.is_soft_deleted, false) = false
     AND COALESCE(p.cash_not_deposited, false) = true
     AND p.payment_date IS NOT NULL
),
cash_pni AS (
  SELECT pa.recipient_name,
         pa.payout_type,
         pa.payout_class,
         EXTRACT(YEAR FROM t.transaction_date)::int AS calendar_year,
         pa.amount,
         'pni'::text AS source
    FROM public.payment_allocation pa
    JOIN public.pni_transaction t ON t.id = pa.pni_transaction_id
   WHERE COALESCE(t.cash_not_deposited, false) = true
     AND t.txn_type = 'deposit'
     AND t.voided_at IS NULL
     AND t.deleted_at IS NULL
     AND t.written_off_at IS NULL
     AND t.transaction_date IS NOT NULL
),
disb AS (
  SELECT COALESCE(
           NULLIF(btrim(de.staff_name), ''),
           NULLIF(btrim(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')), '')
         ) AS recipient_name,
         COALESCE(s.default_payout_type, '1099') AS payout_type,
         COALESCE(de.payout_class, 'A') AS payout_class,
         EXTRACT(YEAR FROM COALESCE(pp.pay_date, db.period_end + 7))::int AS calendar_year,
         de.net_disbursement AS amount,
         'disbursement'::text AS source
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
       round(sum(u.amount), 2)   AS total_amount,
       u.source
  FROM (SELECT * FROM cash
        UNION ALL SELECT * FROM cash_pni
        UNION ALL SELECT * FROM disb) u
 WHERE u.recipient_name IS NOT NULL
 GROUP BY u.recipient_name, u.payout_type, u.payout_class, u.calendar_year, u.source;

COMMENT ON VIEW public.v_payout_summary IS
  'Year-end payout rollup by recipient x type x class x year x source. source=disbursement (class A): disbursement_entry staff payout ledger; year from pay_period.pay_date, falling back to batch period_end + 7 for periods predating pay_period; payout_type from staff.default_payout_type; draft batches excluded. source=payment (class B): payment_allocation splits of cash-not-deposited accounting_payment rows, year from payment_date. source=pni (class B): payment_allocation splits of cash-not-deposited pni_transaction deposits, year from transaction_date.';

GRANT SELECT ON public.v_payout_summary TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
