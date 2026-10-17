-- ============================================================================
-- Transportation revamp — Phase 5: W-9 / 1099 tracking per vendor
-- ============================================================================
-- What this adds (all totals COMPUTED LIVE; nothing stores a running total —
-- docs/PAYMENT_1099_ARCHITECTURE.md §2):
--
--   1. form_1099_report_rows(year) — the body of get_form_1099_report, moved
--      unchanged into an internal function (no client grant) so the year-to-date
--      total, the auto-flag and the Record Payment warning use EXACTLY the
--      report's math. get_form_1099_report(year) is now the finance gate + a
--      select from it; its output is identical (proved by supabase/tests/form_1099).
--   2. get_vendor_1099_ytd(year, vendor_ids) — one row per vendor with recorded
--      payments in a calendar year: total, per-LLC split, threshold, "1099
--      required", W-9 on file, and w9_flag (at/over the threshold, no W-9).
--      Readable by finance or the payout team (can_run_payout()).
--   3. Auto "1099 required": when a recorded payment (contractor_payment or a
--      contractor check_register row) takes a vendor's calendar-year total to
--      form_1099_threshold(year) ($2,000 for 2026+), vendor.is_1099 is set true
--      and one audit_log row is written. It is never set back to false
--      automatically. A vendor whose 1099 type is 'none' (owner said "not
--      reportable") is left alone. The flag never blocks a payment: any error
--      inside it is downgraded to a WARNING.
--   4. vendor_1099_payment_warnings(vendor, pay_date, amount) — the non-blocking
--      Record Payment warning, used by record_transport_payout().
--
-- "W-9 on file" = the vendor's W-9 checkbox (vendor.w9_on_file) OR an uploaded
-- W-9 (vendor.w9_url), so an uploaded W-9 is never flagged as missing.
--
-- Re-runnable: CREATE OR REPLACE / DROP TRIGGER IF EXISTS throughout.
-- Proofs: supabase/tests/form_1099 (refactor + YTD + auto-flag) and
-- supabase/tests/transportation_rides/05_phase5_1099.sql (Record Payment warning).
-- ============================================================================

-- 1. The report body as an internal function ---------------------------------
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
SET search_path TO 'public'
AS $$
BEGIN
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

COMMENT ON FUNCTION public.form_1099_report_rows(int) IS
  'Internal: the get_form_1099_report body without the finance gate, shared by the report, get_vendor_1099_ytd, the 1099 auto-flag and the Record Payment warning so all four agree. No client grant.';

REVOKE ALL ON FUNCTION public.form_1099_report_rows(int) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_form_1099_report(p_tax_year int)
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
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.has_finance_access() THEN
    RAISE EXCEPTION 'Not authorized to read 1099 reporting' USING errcode = '42501';
  END IF;

  RETURN QUERY SELECT * FROM public.form_1099_report_rows(p_tax_year);
END;
$$;

REVOKE ALL ON FUNCTION public.get_form_1099_report(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_form_1099_report(int) TO authenticated, service_role;

-- 2. Year-to-date per vendor ---------------------------------------------------
CREATE OR REPLACE FUNCTION public.vendor_1099_ytd_total(p_vendor_id uuid, p_tax_year int)
RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE(SUM(r.total), 0)
    FROM public.form_1099_report_rows(p_tax_year) r
   WHERE r.vendor_id = p_vendor_id;
$$;

COMMENT ON FUNCTION public.vendor_1099_ytd_total(uuid, int) IS
  'Internal: a vendor''s recorded payments in a calendar year, summed across form types, from form_1099_report_rows. No client grant.';

REVOKE ALL ON FUNCTION public.vendor_1099_ytd_total(uuid, int) FROM PUBLIC, anon, authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_vendor_1099_ytd(int, uuid[]);

CREATE FUNCTION public.get_vendor_1099_ytd(p_tax_year int DEFAULT NULL, p_vendor_ids uuid[] DEFAULT NULL)
RETURNS TABLE (
  vendor_id        uuid,
  tax_year         int,
  ytd_total        numeric,
  payment_count    bigint,
  by_llc           jsonb,    -- [{llc_id, llc_name, total}]
  threshold        numeric,
  meets_threshold  boolean,
  is_1099          boolean,  -- "1099 required"
  form_1099_type   text,
  has_w9           boolean,  -- W-9 checkbox ticked or a W-9 uploaded
  w9_flag          boolean   -- at/over the threshold, reportable, and no W-9
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
#variable_conflict use_column
DECLARE
  v_year int := COALESCE(p_tax_year, EXTRACT(YEAR FROM (now() AT TIME ZONE 'America/Los_Angeles'))::int);
BEGIN
  IF NOT (public.has_finance_access() OR public.can_run_payout()) THEN
    RAISE EXCEPTION 'Not authorized to read vendor 1099 totals' USING errcode = '42501';
  END IF;

  RETURN QUERY
  WITH r AS (
    SELECT rr.vendor_id, rr.total, rr.payment_count, rr.by_llc
      FROM public.form_1099_report_rows(v_year) rr
     WHERE rr.vendor_id IS NOT NULL
       AND (p_vendor_ids IS NULL OR rr.vendor_id = ANY (p_vendor_ids))
  ),
  money AS (
    SELECT r.vendor_id, SUM(r.total) AS total, SUM(r.payment_count)::bigint AS n
      FROM r GROUP BY r.vendor_id
  ),
  llc_split AS (
    SELECT r.vendor_id, e->>'llc_id' AS llc_id, MAX(e->>'llc_name') AS llc_name,
           SUM((e->>'total')::numeric) AS total
      FROM r CROSS JOIN LATERAL jsonb_array_elements(r.by_llc) e
     GROUP BY r.vendor_id, e->>'llc_id'
  )
  SELECT
    m.vendor_id,
    v_year,
    m.total,
    m.n,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('llc_id', s.llc_id, 'llc_name', s.llc_name, 'total', s.total)
                               ORDER BY s.total DESC, s.llc_id)
                FROM llc_split s WHERE s.vendor_id = m.vendor_id), '[]'::jsonb),
    public.form_1099_threshold(v_year),
    m.total >= public.form_1099_threshold(v_year),
    COALESCE(v.is_1099, false),
    v.form_1099_type,
    (COALESCE(v.w9_on_file, false) OR NULLIF(BTRIM(COALESCE(v.w9_url, '')), '') IS NOT NULL),
    (m.total >= public.form_1099_threshold(v_year)
       AND v.form_1099_type IS DISTINCT FROM 'none'
       AND NOT (COALESCE(v.w9_on_file, false) OR NULLIF(BTRIM(COALESCE(v.w9_url, '')), '') IS NOT NULL))
  FROM money m
  JOIN public.vendor v ON v.id = m.vendor_id
  ORDER BY m.total DESC;
END;
$$;

COMMENT ON FUNCTION public.get_vendor_1099_ytd(int, uuid[]) IS
  'Per-vendor recorded payments for a calendar year (default: this year, Pacific), computed live from form_1099_report_rows — the same math as get_form_1099_report. w9_flag = at/over form_1099_threshold, not typed "none", and no W-9 (checkbox or upload). Finance or can_run_payout().';

REVOKE ALL ON FUNCTION public.get_vendor_1099_ytd(int, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_vendor_1099_ytd(int, uuid[]) TO authenticated, service_role;

-- 3. Automatic "1099 required" -----------------------------------------------
CREATE OR REPLACE FUNCTION public.vendor_1099_auto_flag(p_vendor_id uuid, p_tax_year int)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_vendor public.vendor%ROWTYPE;
  v_total  numeric;
  v_thr    numeric := public.form_1099_threshold(p_tax_year);
  v_name   text;
  v_email  text;
BEGIN
  SELECT * INTO v_vendor FROM public.vendor WHERE id = p_vendor_id;
  IF NOT FOUND OR v_vendor.is_1099 IS TRUE OR v_vendor.form_1099_type = 'none' THEN
    RETURN false;
  END IF;

  v_total := public.vendor_1099_ytd_total(p_vendor_id, p_tax_year);
  IF v_total < v_thr THEN
    RETURN false;
  END IF;

  UPDATE public.vendor SET is_1099 = true WHERE id = p_vendor_id AND is_1099 IS NOT TRUE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  v_name := COALESCE(NULLIF(BTRIM(v_vendor.display_name), ''), v_vendor.name);
  SELECT up.email INTO v_email FROM public.user_profile up WHERE up.id = auth.uid();

  INSERT INTO public.audit_log (
    occurred_at, actor_id, actor_email, actor_name, source,
    event_category, action, entity_type, entity_id, resident_id,
    field_changes, ip_address, user_agent, notes
  ) VALUES (
    now(), auth.uid(), v_email, NULL, 'system',
    'mutation', 'update', 'vendor', p_vendor_id::text, NULL,
    jsonb_build_object('is_1099', jsonb_build_object('old', COALESCE(v_vendor.is_1099, false), 'new', true)),
    NULL, NULL,
    format('1099 required set automatically: %s was paid %s in %s, reaching the %s 1099 threshold.',
           v_name, to_char(v_total, 'FM$999,999,990.00'), p_tax_year, to_char(v_thr, 'FM$999,999,990.00'))
  );
  RETURN true;
END;
$$;

COMMENT ON FUNCTION public.vendor_1099_auto_flag(uuid, int) IS
  'Internal: sets vendor.is_1099 = true (+ one audit_log row) once the vendor''s calendar-year total reaches form_1099_threshold. Never clears it; skips form_1099_type = none. No client grant.';

REVOKE ALL ON FUNCTION public.vendor_1099_auto_flag(uuid, int) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.tg_contractor_payment_1099_auto_flag()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_vendor uuid;
BEGIN
  IF NEW.status = 'voided' OR NEW.taxable_1099 IS NOT TRUE OR NEW.pay_date IS NULL THEN
    RETURN NULL;
  END IF;
  -- Same payee resolution as the report: the vendor, else the vendor linked to the staff member.
  v_vendor := COALESCE(NEW.vendor_id, (
    SELECT v.id FROM public.vendor v
     WHERE NEW.staff_id IS NOT NULL AND v.staff_id = NEW.staff_id
     ORDER BY (v.is_active IS DISTINCT FROM false) DESC, v.created_at
     LIMIT 1));
  IF v_vendor IS NULL OR EXISTS (
       SELECT 1 FROM public.vendor v
        WHERE v.id = v_vendor AND (v.is_1099 IS TRUE OR v.form_1099_type = 'none')) THEN
    RETURN NULL;
  END IF;
  BEGIN
    PERFORM public.vendor_1099_auto_flag(v_vendor, EXTRACT(YEAR FROM NEW.pay_date)::int);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '1099 auto-flag skipped for vendor %: %', v_vendor, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_contractor_payment_1099_auto_flag() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_contractor_payment_1099_auto_flag ON public.contractor_payment;
CREATE TRIGGER trg_contractor_payment_1099_auto_flag
  AFTER INSERT OR UPDATE OF status, net_amount, pay_date, vendor_id, staff_id, taxable_1099
  ON public.contractor_payment
  FOR EACH ROW EXECUTE FUNCTION public.tg_contractor_payment_1099_auto_flag();

CREATE OR REPLACE FUNCTION public.tg_check_register_1099_auto_flag()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.check_type IS DISTINCT FROM 'contractor' OR NEW.status = 'void'
     OR NEW.vendor_id IS NULL OR NEW.check_date IS NULL THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.vendor v
              WHERE v.id = NEW.vendor_id AND (v.is_1099 IS TRUE OR v.form_1099_type = 'none')) THEN
    RETURN NULL;
  END IF;
  BEGIN
    PERFORM public.vendor_1099_auto_flag(NEW.vendor_id, EXTRACT(YEAR FROM NEW.check_date)::int);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '1099 auto-flag skipped for vendor %: %', NEW.vendor_id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_check_register_1099_auto_flag() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_check_register_1099_auto_flag ON public.check_register;
CREATE TRIGGER trg_check_register_1099_auto_flag
  AFTER INSERT OR UPDATE OF status, amount, check_date, vendor_id, check_type
  ON public.check_register
  FOR EACH ROW EXECUTE FUNCTION public.tg_check_register_1099_auto_flag();

-- 4. The Record Payment warning (never blocks) ---------------------------------
CREATE OR REPLACE FUNCTION public.vendor_1099_payment_warnings(p_vendor_id uuid, p_pay_date date, p_amount numeric)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_vendor public.vendor%ROWTYPE;
  v_year   int;
  v_thr    numeric;
  v_after  numeric;
  v_name   text;
  v_has_w9 boolean;
  v_out    jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_vendor FROM public.vendor WHERE id = p_vendor_id;
  IF NOT FOUND OR p_pay_date IS NULL THEN
    RETURN v_out;
  END IF;
  v_name   := COALESCE(NULLIF(BTRIM(v_vendor.display_name), ''), v_vendor.name);
  v_has_w9 := COALESCE(v_vendor.w9_on_file, false) OR NULLIF(BTRIM(COALESCE(v_vendor.w9_url, '')), '') IS NOT NULL;
  v_year   := EXTRACT(YEAR FROM p_pay_date)::int;
  v_thr    := public.form_1099_threshold(v_year);
  v_after  := public.vendor_1099_ytd_total(p_vendor_id, v_year) + COALESCE(p_amount, 0);

  IF v_after >= v_thr AND v_vendor.form_1099_type IS DISTINCT FROM 'none' THEN
    IF NOT v_has_w9 THEN
      v_out := v_out || to_jsonb(format(
        'With this payment %s has been paid %s in %s, at or over the %s 1099 threshold, and no W-9 is on file. Get a W-9 before year-end.',
        v_name, to_char(v_after, 'FM$999,999,990.00'), v_year, to_char(v_thr, 'FM$999,999,990.00')));
    END IF;
    IF v_vendor.is_1099 IS NOT TRUE THEN
      v_out := v_out || to_jsonb(format('%s will be marked "1099 required".', v_name));
    END IF;
  ELSIF NOT v_has_w9 THEN
    v_out := v_out || to_jsonb(format('No W-9 on file for %s.', v_name));
  END IF;
  RETURN v_out;
END;
$$;

COMMENT ON FUNCTION public.vendor_1099_payment_warnings(uuid, date, numeric) IS
  'Internal: non-blocking Record Payment warnings for a vendor payment — over the 1099 threshold with no W-9, about to be marked 1099 required, or simply no W-9. Used by record_transport_payout. No client grant.';

REVOKE ALL ON FUNCTION public.vendor_1099_payment_warnings(uuid, date, numeric) FROM PUBLIC, anon, authenticated, service_role;

-- 5. Catch up this year once (live on 2026-10-16: changes 0 vendors — every
--    vendor at/over $2,000 already has is_1099 = true).
DO $$
DECLARE
  v_year int := EXTRACT(YEAR FROM (now() AT TIME ZONE 'America/Los_Angeles'))::int;
  r record;
BEGIN
  FOR r IN
    SELECT DISTINCT rr.vendor_id
      FROM public.form_1099_report_rows(v_year) rr
      JOIN public.vendor v ON v.id = rr.vendor_id
     WHERE v.is_1099 IS NOT TRUE AND v.form_1099_type IS DISTINCT FROM 'none'
  LOOP
    PERFORM public.vendor_1099_auto_flag(r.vendor_id, v_year);
  END LOOP;
END $$;
