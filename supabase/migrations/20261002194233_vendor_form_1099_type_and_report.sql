-- ─────────────────────────────────────────────────────────────────────────────
-- 1099 form type on payees + year-end 1099 report.
--
-- WHAT THIS ADDS
--   1. vendor.form_1099_type  — nullable text, one of 'nec' | 'misc_rent' | 'none'.
--        nec        contractor / placement pay   → 1099-NEC box 1
--        misc_rent  rent paid to a landlord       → 1099-MISC box 1
--        none       not reportable (corporation, government, …)
--      NULL means "not set yet". No existing row is edited or backfilled here;
--      the owner sets types by data update after merge.
--   2. form_1099_threshold(year) — the IRS reporting floor for a tax year:
--      $600 through 2025, $2,000 for 2026 and later.
--   3. get_form_1099_report(year) — one row per (payee, form type) for a
--      calendar year, computed LIVE from the two payment sources. Nothing is
--      stored (docs/PAYMENT_1099_ARCHITECTURE.md §2: no derived totals, ever).
--
-- SOURCES AND HOW THEY ARE KEPT FROM DOUBLE COUNTING
--   • contractor_payment is the 1099 ledger (status <> 'voided', taxable_1099).
--     Every ledger row is a payment to a worker, so its form type is ALWAYS
--     'nec', whatever the vendor says. vendor_id may be null on backfilled rows;
--     those resolve to the vendor linked to the staff record (vendor.staff_id).
--   • check_register with check_type = 'contractor' (status <> 'void') is added
--     ONLY where no ledger row points at it (contractor_payment.check_register_id).
--     Payout Runs write both rows for one payment, so without this exclusion
--     every run would count twice. These register-only rows take the vendor's
--     form_1099_type, defaulting to 'nec' when it is not set — the row is
--     flagged (form_type_defaulted) so a landlord still typed NULL is visible.
--
-- MONEY TABLES ARE NOT TOUCHED. check_register and contractor_payment are read only.
-- Re-runnable: every statement is IF NOT EXISTS / CREATE OR REPLACE.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. The column -----------------------------------------------------------------
ALTER TABLE public.vendor ADD COLUMN IF NOT EXISTS form_1099_type text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'vendor_form_1099_type_check'
      AND conrelid = 'public.vendor'::regclass
  ) THEN
    ALTER TABLE public.vendor
      ADD CONSTRAINT vendor_form_1099_type_check
      CHECK (form_1099_type IS NULL OR form_1099_type IN ('nec', 'misc_rent', 'none'));
  END IF;
END $$;

COMMENT ON COLUMN public.vendor.form_1099_type IS
  'Which 1099 this payee''s payments report on: nec (contractor/placement pay, 1099-NEC), misc_rent (rent to a landlord, 1099-MISC box 1), none (not reportable). NULL = not set. Staff payments in contractor_payment are always NEC regardless of this value.';

-- 2. The threshold ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.form_1099_threshold(p_tax_year int)
RETURNS numeric
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE WHEN p_tax_year >= 2026 THEN 2000::numeric ELSE 600::numeric END;
$$;

COMMENT ON FUNCTION public.form_1099_threshold(int) IS
  '1099 reporting floor per payee for a tax year: $600 for 2025 and earlier, $2,000 for payments made in 2026 or later.';

-- 3. The report -------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_form_1099_report(p_tax_year int)
RETURNS TABLE (
  form_type           text,     -- effective form: 'nec' | 'misc_rent' | 'none'
  vendor_id           uuid,
  staff_id            uuid,
  payee_name          text,
  payee_type          text,
  form_1099_type      text,     -- as stored on the vendor; NULL = not set yet
  form_type_defaulted boolean,  -- some register money used the 'nec' default because the vendor has no type
  ledger_total        numeric,  -- from contractor_payment
  register_total      numeric,  -- from contractor checks with no ledger row
  total               numeric,
  payment_count       bigint,
  by_llc              jsonb,    -- [{llc_id, llc_name, total}] — the per-issuer split
  threshold           numeric,
  meets_threshold     boolean,
  has_w9              boolean,
  w9_missing          boolean,
  w9_received_at      date,
  tax_id_type         text,
  tax_id_last4        text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.has_finance_access() THEN
    RAISE EXCEPTION 'Not authorized to read 1099 reporting' USING errcode = '42501';
  END IF;

  RETURN QUERY
  WITH ledger AS (
    -- The 1099 ledger. Always NEC: these are payments to workers.
    SELECT
      COALESCE(cp.vendor_id, sv.id)  AS vendor_id,
      cp.staff_id,
      cp.llc_id,
      cp.net_amount                  AS amount,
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
  register AS (
    -- Contractor checks the ledger does not already carry.
    SELECT
      cr.vendor_id,
      NULL::uuid                            AS staff_id,
      cr.llc_id,
      cr.amount,
      COALESCE(v.form_1099_type, 'nec')     AS form_type,
      (v.form_1099_type IS NULL)            AS defaulted,
      false                                 AS is_ledger
    FROM public.check_register cr
    LEFT JOIN public.vendor v ON v.id = cr.vendor_id
    WHERE cr.check_type = 'contractor'
      AND cr.status <> 'void'
      AND EXTRACT(YEAR FROM cr.check_date) = p_tax_year
      AND NOT EXISTS (
        SELECT 1 FROM public.contractor_payment cp WHERE cp.check_register_id = cr.id
      )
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
  per_payee AS (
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

COMMENT ON FUNCTION public.get_form_1099_report(int) IS
  'Year-end 1099 report: one row per (payee, form type) for a calendar year, computed live from contractor_payment (always NEC) plus contractor check_register rows no ledger row covers (vendor.form_1099_type, default nec). Finance access required.';

REVOKE ALL ON FUNCTION public.form_1099_threshold(int)   FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_form_1099_report(int)  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.form_1099_threshold(int)  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_form_1099_report(int) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
