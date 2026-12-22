-- 1099 report: count each payout as the amount paid BEFORE loan / advance
-- deductions (net_amount + loan_deduction), not the amount left after them.
--
-- Why (read on live 2026-12-22, 2026 tax year, non-voided taxable rows):
--   net only               $2,493,115.89  (today; loan installments missing)
--   gross, else net        $2,494,335.69  (gross = days x rate; drops $5,181.00
--                                          of extra pay on 27 payouts, and 3
--                                          payouts carry gross 0)
--   net + loan_deduction   $2,498,605.89  (this migration)
-- A loan installment taken out of a payout was still paid to the worker, so it
-- belongs in box 1. The payout statements (src/lib/payoutStatementModel.js)
-- use the same rule, so a person's statement and their 1099 row agree.
--
-- Only the ledger amount line changes. The register rows, the duplicate
-- suppression (which compares a check with the money that actually left the
-- bank, cp.net_amount), the threshold, W-9 flags and grants are unchanged.
-- The function body is otherwise the live body byte for byte
-- (md5 e5381b02a1f6c25dfaa68685cc631984 before this change).

CREATE OR REPLACE FUNCTION public.form_1099_report_rows(p_tax_year int)
RETURNS TABLE (
  form_type                 text,     -- effective form: 'nec' | 'misc_rent' | 'none'
  vendor_id                 uuid,
  staff_id                  uuid,
  payee_name                text,
  payee_type                text,
  form_1099_type            text,     -- as stored on the vendor; NULL = not set yet
  form_type_defaulted       boolean,  -- some register money used the 'nec' default because the vendor has no type
  ledger_total              numeric,  -- from contractor_payment
  register_total            numeric,  -- from contractor checks with no ledger row
  total                     numeric,
  payment_count             bigint,
  register_suppressed_count bigint,   -- contractor checks dropped as duplicates of an unlinked ledger row (see below)
  register_suppressed_total numeric,
  by_llc                    jsonb,    -- [{llc_id, llc_name, total}] — the per-issuer split
  threshold                 numeric,
  meets_threshold           boolean,
  has_w9                    boolean,
  w9_missing                boolean,
  w9_received_at            date,
  tax_id_type               text,
  tax_id_last4              text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RETURN QUERY
  WITH ledger AS (
    -- The 1099 ledger. Always NEC: these are payments to workers.
    SELECT
      COALESCE(cp.vendor_id, sv.id)  AS vendor_id,
      cp.staff_id,
      cp.llc_id,
      -- What the worker was paid before any loan / advance installment was
      -- taken out (2026-12-22). Not cp.gross: gross is days x rate and misses
      -- extra pay added at payout time; net alone leaves out the loan money.
      cp.net_amount + COALESCE(cp.loan_deduction, 0) AS amount,
      'nec'::text                    AS form_type,
      false                          AS defaulted,
      true                           AS is_ledger
    FROM public.contractor_payment cp
    LEFT JOIN LATERAL (
      SELECT v.id FROM public.vendor v
      WHERE cp.vendor_id IS NULL AND v.staff_id = cp.staff_id
      ORDER BY (v.is_active IS DISTINCT FROM false) DESC, v.created_at
      LIMIT 1
    ) sv ON true
    WHERE cp.status <> 'voided'
      AND cp.taxable_1099 = true
      AND EXTRACT(YEAR FROM cp.pay_date) = p_tax_year
  ),
  register_candidates AS (
    -- Contractor checks no ledger row is LINKED to (contractor_payment.check_register_id).
    SELECT
      cr.id,
      cr.vendor_id,
      v.staff_id                            AS vendor_staff_id,
      cr.llc_id,
      cr.amount,
      cr.check_date,
      COALESCE(v.form_1099_type, 'nec')     AS form_type,
      (v.form_1099_type IS NULL)            AS defaulted,
      -- Position among same-payee / same-day / same-amount checks, so one
      -- unlinked ledger row can cancel at most ONE of them.
      ROW_NUMBER() OVER (
        PARTITION BY cr.vendor_id, cr.check_date, cr.amount
        ORDER BY cr.created_at, cr.id
      )                                     AS dup_rank
    FROM public.check_register cr
    LEFT JOIN public.vendor v ON v.id = cr.vendor_id
    WHERE cr.check_type = 'contractor'
      AND cr.status <> 'void'
      AND EXTRACT(YEAR FROM cr.check_date) = p_tax_year
      AND NOT EXISTS (
        SELECT 1 FROM public.contractor_payment cp WHERE cp.check_register_id = cr.id
      )
  ),
  unlinked_ledger_matches AS (
    -- UNLINKED, non-voided ledger rows that look like the same money as a
    -- candidate check: same payee (vendor, or the vendor's staff), same day,
    -- same amount. The disbursement backfill wrote ledger rows without
    -- check_register_id; hand-typed register rows for the same payout would
    -- otherwise count twice. Counted per (payee, day, amount) so N ledger rows
    -- cancel at most N checks, never one row cancelling several.
    SELECT rc.vendor_id, rc.check_date, rc.amount, COUNT(DISTINCT cp.id) AS n
    FROM (SELECT DISTINCT c.vendor_id, c.vendor_staff_id, c.check_date, c.amount
            FROM register_candidates c WHERE c.vendor_id IS NOT NULL) rc
    JOIN public.contractor_payment cp
      ON cp.check_register_id IS NULL
     AND cp.status <> 'voided'
     AND cp.pay_date = rc.check_date
     AND cp.net_amount = rc.amount
     AND (cp.vendor_id = rc.vendor_id
          OR (rc.vendor_staff_id IS NOT NULL AND cp.staff_id = rc.vendor_staff_id))
    GROUP BY 1, 2, 3
  ),
  register_marked AS (
    SELECT c.*, (c.dup_rank <= COALESCE(m.n, 0)) AS suppressed
    FROM register_candidates c
    LEFT JOIN unlinked_ledger_matches m
      ON m.vendor_id = c.vendor_id AND m.check_date = c.check_date AND m.amount = c.amount
  ),
  register AS (
    SELECT rm.vendor_id, NULL::uuid AS staff_id, rm.llc_id, rm.amount, rm.form_type, rm.defaulted, false AS is_ledger
    FROM register_marked rm
    WHERE NOT rm.suppressed
  ),
  suppressed AS (
    SELECT rm.form_type, rm.vendor_id::text AS payee_key, rm.vendor_id,
           COUNT(*) AS suppressed_count, SUM(rm.amount) AS suppressed_total
    FROM register_marked rm
    WHERE rm.suppressed
    GROUP BY 1, 2, 3
  ),
  rows_all AS (
    SELECT * FROM ledger
    UNION ALL
    SELECT * FROM register
  ),
  keyed AS (
    SELECT
      r.*,
      COALESCE(r.vendor_id::text, 'staff:' || r.staff_id::text, 'unlinked') AS payee_key
    FROM rows_all r
  ),
  per_llc AS (
    SELECT k.form_type, k.payee_key, k.llc_id, SUM(k.amount) AS llc_total
    FROM keyed k
    GROUP BY 1, 2, 3
  ),
  per_payee_money AS (
    SELECT
      k.form_type,
      k.payee_key,
      MAX(k.vendor_id::text)::uuid                                   AS vendor_id,
      MAX(k.staff_id::text)::uuid                                    AS staff_id,
      BOOL_OR(k.defaulted)                                           AS form_type_defaulted,
      COALESCE(SUM(k.amount) FILTER (WHERE k.is_ledger), 0)          AS ledger_total,
      COALESCE(SUM(k.amount) FILTER (WHERE NOT k.is_ledger), 0)      AS register_total,
      SUM(k.amount)                                                  AS total,
      COUNT(*)                                                       AS payment_count
    FROM keyed k
    GROUP BY 1, 2
  ),
  per_payee AS (
    -- FULL join so a payee whose only register money under a form type was
    -- suppressed still gets a (zero-total) row that says so.
    SELECT
      COALESCE(pm.form_type, sp.form_type)                 AS form_type,
      COALESCE(pm.payee_key, sp.payee_key)                 AS payee_key,
      COALESCE(pm.vendor_id, sp.vendor_id)                 AS vendor_id,
      pm.staff_id,
      COALESCE(pm.form_type_defaulted, false)              AS form_type_defaulted,
      COALESCE(pm.ledger_total, 0)                         AS ledger_total,
      COALESCE(pm.register_total, 0)                       AS register_total,
      COALESCE(pm.total, 0)                                AS total,
      COALESCE(pm.payment_count, 0)                        AS payment_count,
      COALESCE(sp.suppressed_count, 0)                     AS register_suppressed_count,
      COALESCE(sp.suppressed_total, 0)                     AS register_suppressed_total
    FROM per_payee_money pm
    FULL OUTER JOIN suppressed sp
      ON sp.form_type = pm.form_type AND sp.payee_key = pm.payee_key
  )
  SELECT
    p.form_type,
    p.vendor_id,
    COALESCE(p.staff_id, v.staff_id)                                 AS staff_id,
    COALESCE(
      NULLIF(v.display_name, ''), NULLIF(v.name, ''),
      NULLIF(TRIM(COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')), ''),
      'Unlinked payee'
    )                                                                AS payee_name,
    v.payee_type,
    v.form_1099_type,
    p.form_type_defaulted,
    p.ledger_total,
    p.register_total,
    p.total,
    p.payment_count,
    p.register_suppressed_count,
    p.register_suppressed_total,
    (
      SELECT COALESCE(jsonb_agg(
               jsonb_build_object('llc_id', pl.llc_id, 'llc_name', l.name, 'total', pl.llc_total)
               ORDER BY pl.llc_total DESC, pl.llc_id), '[]'::jsonb)
      FROM per_llc pl
      LEFT JOIN public.llc l ON l.llc_id = pl.llc_id
      WHERE pl.form_type = p.form_type AND pl.payee_key = p.payee_key
    )                                                                AS by_llc,
    public.form_1099_threshold(p_tax_year)                           AS threshold,
    (p.total >= public.form_1099_threshold(p_tax_year))              AS meets_threshold,
    (v.w9_url IS NOT NULL AND v.w9_url <> '')                        AS has_w9,
    (v.id IS NULL OR v.w9_url IS NULL OR v.w9_url = '')              AS w9_missing,
    v.w9_received_at,
    v.tax_id_type,
    v.tax_id_last4
  FROM per_payee p
  LEFT JOIN public.vendor v ON v.id = p.vendor_id
  LEFT JOIN public.staff  s ON s.id = COALESCE(p.staff_id, v.staff_id)
  ORDER BY p.form_type, p.total DESC, 4;
END;
$$;

revoke all on function public.form_1099_report_rows(integer) from public, anon;

-- The staff profile's per-year 1099 totals use the same sum, so the profile,
-- the statements and the report show one figure. Live body otherwise
-- unchanged (md5 e40397d52390da4085605e11a5ec0d13 before); grants kept.
CREATE OR REPLACE FUNCTION public.get_staff_1099_totals(p_staff_id uuid)
 RETURNS TABLE(tax_year integer, llc_id text, llc_name text, total numeric, payment_count bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT date_part('year', cp.pay_date)::int, cp.llc_id, COALESCE(l.name, cp.llc_id),
         SUM(cp.net_amount + COALESCE(cp.loan_deduction, 0)), COUNT(*)
  FROM contractor_payment cp
  LEFT JOIN llc l ON l.llc_id = cp.llc_id
  -- Payroll tier only; anyone else, and a call with no signed-in user, gets
  -- zero rows.
  WHERE (SELECT public.can_run_payout())
    AND cp.staff_id = p_staff_id AND cp.status <> 'voided' AND cp.taxable_1099 = true
  GROUP BY 1,2,3 ORDER BY 1 DESC, 4 DESC;
$function$;

revoke all on function public.get_staff_1099_totals(uuid) from public, anon;
