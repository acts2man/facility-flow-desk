-- Accounting Exceptions engine (Phase 1).
--
-- Leadership-only detection layer over checks/payouts, expense coding,
-- deposits/billing, bank rec, corrections, and billing setup. READ-ONLY: the
-- scan function never writes to any table except accounting_exception itself.
-- Role set mirrors _can_read_audit_log(): executive_director, app_manager,
-- it_department, compliance_manager (documented in
-- docs/ACCOUNTING_EXCEPTIONS_ARCHITECTURE.md as "Leadership" for this feature).

-- ---------------------------------------------------------------------------
-- 1. accounting_exception table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.accounting_exception (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exception_key    text NOT NULL,        -- stable natural key: rule + entity, for upsert-without-duplicate
  exception_type   text NOT NULL,
  severity         text NOT NULL CHECK (severity IN ('low','medium','high')),
  entity_type      text NOT NULL,
  entity_id        text NOT NULL,
  link             text,
  amount           numeric,
  entered_by       text,
  entered_at       timestamptz,
  detail           text NOT NULL,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','not_an_error')),
  resolved_by      text,
  resolved_at      timestamptz,
  resolution_note  text,
  first_seen_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (exception_key)
);

CREATE INDEX IF NOT EXISTS idx_accounting_exception_status ON public.accounting_exception (status);
CREATE INDEX IF NOT EXISTS idx_accounting_exception_type ON public.accounting_exception (exception_type);
CREATE INDEX IF NOT EXISTS idx_accounting_exception_first_seen ON public.accounting_exception (first_seen_at);

ALTER TABLE public.accounting_exception ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public._is_accounting_exceptions_leadership()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public._has_functional_role(
    ARRAY['executive_director','app_manager','it_department','compliance_manager']);
$$;
GRANT EXECUTE ON FUNCTION public._is_accounting_exceptions_leadership() TO authenticated;

DROP POLICY IF EXISTS accounting_exception_leadership_select ON public.accounting_exception;
CREATE POLICY accounting_exception_leadership_select ON public.accounting_exception
  FOR SELECT TO authenticated
  USING (public._is_accounting_exceptions_leadership());

DROP POLICY IF EXISTS accounting_exception_leadership_update ON public.accounting_exception;
CREATE POLICY accounting_exception_leadership_update ON public.accounting_exception
  FOR UPDATE TO authenticated
  USING (public._is_accounting_exceptions_leadership())
  WITH CHECK (public._is_accounting_exceptions_leadership());

-- Inserts/upserts only happen via accounting_exceptions_scan(), which is
-- SECURITY DEFINER, so no INSERT policy is granted to authenticated directly.

-- ---------------------------------------------------------------------------
-- 2. accounting_exceptions_scan() — READ-ONLY derivation, upserts findings
-- ---------------------------------------------------------------------------
-- Each rule below is one CTE. Rules marked "REUSED" read an existing
-- system_alert row rather than re-deriving the condition (per the addendum:
-- do not duplicate billing-date-reconcile / recurring billing / compliance
-- alert logic that already runs daily). See docs/ACCOUNTING_EXCEPTIONS_ARCHITECTURE.md
-- section 6 for the full NEW-vs-REUSED table.
CREATE OR REPLACE FUNCTION public.accounting_exceptions_scan()
RETURNS TABLE(
  exception_type text, severity text, entity_type text, entity_id text,
  link text, amount numeric, entered_by text, entered_at timestamptz, detail text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_today date := (now() at time zone 'America/Los_Angeles')::date;
BEGIN
  IF NOT public._is_accounting_exceptions_leadership() THEN
    RAISE EXCEPTION 'Not authorized to run accounting_exceptions_scan()';
  END IF;

  RETURN QUERY

  -- ===== CHECKS & PAYOUTS ====================================================

  -- R1 NEW: check amount != the disbursement it was cut for
  SELECT 'check_amount_mismatch', 'high', 'check_register', cr.id::text,
         '/check-register?id=' || cr.id, cr.amount,
         (SELECT COALESCE(up.display_name, up.email) FROM user_profile up WHERE up.id = cr.created_by_user_id),
         cr.created_at,
         format('Check #%s for %s is $%s but the linked payout owed $%s (staff_id %s)',
                cr.check_number, de.staff_name, cr.amount, de.net_disbursement, de.staff_id)
  FROM check_register cr
  JOIN disbursement_entry de ON de.id = cr.disbursement_entry_id
  WHERE cr.status <> 'void' AND de.voided_at IS NULL
    AND round(cr.amount, 2) <> round(de.net_disbursement, 2)

  UNION ALL
  -- R2 NEW: worker paid via a general check instead of the payout flow
  SELECT 'staff_paid_via_general_check', 'medium', 'check_register', cr.id::text,
         '/check-register?id=' || cr.id, cr.amount, NULL, cr.created_at,
         format('Check #%s (%s) pays vendor %s, who is linked to a staff record, but is not tied to a disbursement_entry',
                cr.check_number, cr.check_type, v.name)
  FROM check_register cr
  JOIN vendor v ON v.id = cr.vendor_id
  WHERE v.staff_id IS NOT NULL
    AND cr.disbursement_entry_id IS NULL
    AND cr.check_type <> 'payroll'
    AND cr.status <> 'void'

  UNION ALL
  -- R3 NEW: payout owed, no check/ACH recorded 3+ days after pay date
  SELECT 'payout_owed_no_check', 'high', 'disbursement_entry', de.id::text,
         '/check-register', de.net_disbursement, NULL, de.created_at,
         format('%s owed $%s (paid_date %s) has no check_register row and payment_status=%s',
                de.staff_name, de.net_disbursement, de.paid_date, de.payment_status)
  FROM disbursement_entry de
  WHERE de.voided_at IS NULL
    AND de.net_disbursement > 0
    AND de.check_register_id IS NULL
    AND de.payment_status NOT IN ('sent','cleared','voided')
    AND de.paid_date IS NOT NULL AND de.paid_date < v_today - 3

  UNION ALL
  -- R4 NEW: duplicate check number on one bank account
  SELECT 'duplicate_check_number', 'high', 'check_register', cr.id::text,
         '/check-register?id=' || cr.id, cr.amount, NULL, cr.created_at,
         format('Check #%s appears %s times on bank_account %s', cr.check_number, cnt.n, cr.bank_account_id)
  FROM check_register cr
  JOIN (SELECT bank_account_id, check_number, count(*) n
          FROM check_register WHERE status <> 'void'
         GROUP BY 1,2 HAVING count(*) > 1) cnt
    ON cnt.bank_account_id = cr.bank_account_id AND cnt.check_number = cr.check_number
  WHERE cr.status <> 'void'

  UNION ALL
  -- R5 NEW: same payee+amount+check number reused across two different bank accounts
  SELECT 'check_number_cross_account_reuse', 'high', 'check_register', cr.id::text,
         '/check-register?id=' || cr.id, cr.amount, NULL, cr.created_at,
         format('Check #%s for $%s to vendor %s also appears on a different bank account', cr.check_number, cr.amount, cr.vendor_id)
  FROM check_register cr
  WHERE cr.status <> 'void'
    AND EXISTS (
      SELECT 1 FROM check_register cr2
       WHERE cr2.status <> 'void' AND cr2.id <> cr.id
         AND cr2.check_number = cr.check_number AND cr2.amount = cr.amount
         AND cr2.vendor_id IS NOT DISTINCT FROM cr.vendor_id
         AND cr2.bank_account_id <> cr.bank_account_id)

  UNION ALL
  -- R6 NEW: checks outstanding more than 30 days
  SELECT 'check_outstanding_over_30_days', 'medium', 'check_register', cr.id::text,
         '/check-register?id=' || cr.id, cr.amount, NULL, cr.created_at,
         format('Check #%s dated %s has been outstanding %s days', cr.check_number, cr.check_date, v_today - cr.check_date)
  FROM check_register cr
  WHERE cr.status = 'outstanding' AND cr.check_date < v_today - 30

  -- ===== EXPENSE CODING =======================================================

  UNION ALL
  -- R7 NEW: "999 Uncategorized / Unknown" category used on a check
  SELECT 'uncategorized_expense_category', 'low', 'check_register', cr.id::text,
         '/check-register?id=' || cr.id, cr.amount, NULL, cr.created_at,
         format('Check #%s is coded to 999 Uncategorized / Unknown', cr.check_number)
  FROM check_register cr
  WHERE cr.category_id = '3c326431-c3c3-438c-9ab0-56217aa8921a'
    AND cr.status <> 'void'

  UNION ALL
  -- R8 NEW: vendor coded off its own majority category
  SELECT 'vendor_category_drift', 'low', 'check_register', cr.id::text,
         '/check-register?id=' || cr.id, cr.amount, NULL, cr.created_at,
         format('Check #%s codes vendor %s to category %s; that vendor''s usual category is %s',
                cr.check_number, cr.vendor_id, cr.category_id, maj.majority_category_id)
  FROM check_register cr
  JOIN (
    SELECT vendor_id, category_id AS majority_category_id FROM (
      SELECT vendor_id, category_id, count(*) c,
             row_number() OVER (PARTITION BY vendor_id ORDER BY count(*) DESC) rn
        FROM check_register WHERE status <> 'void' AND vendor_id IS NOT NULL AND category_id IS NOT NULL
       GROUP BY vendor_id, category_id
    ) x WHERE rn = 1
  ) maj ON maj.vendor_id = cr.vendor_id
  WHERE cr.status <> 'void' AND cr.category_id IS NOT NULL
    AND cr.category_id <> maj.majority_category_id
    AND (SELECT count(*) FROM check_register c2 WHERE c2.vendor_id = cr.vendor_id AND c2.status <> 'void') >= 4

  -- ===== DEPOSITS & BILLING (surfaced from existing daily jobs) ==============

  UNION ALL
  -- R9 REUSED: paid_without_payment_record alert (payment recorded, no matching bank deposit)
  SELECT 'payment_no_bank_deposit', COALESCE(sa.severity, 'medium'), 'system_alert', sa.id::text,
         COALESCE(sa.action_url, ''), NULL, NULL, sa.triggered_at,
         'Surfaced from existing system_alert.alert_type=paid_without_payment_record: ' || sa.description
  FROM system_alert sa
  WHERE sa.alert_type = 'paid_without_payment_record' AND sa.resolved_at IS NULL

  UNION ALL
  -- R10 REUSED: billing_gap_detected (active resident, no invoice this month / vice versa)
  SELECT 'billing_gap', COALESCE(sa.severity, 'medium'), 'system_alert', sa.id::text,
         COALESCE(sa.action_url, ''), NULL, NULL, sa.triggered_at,
         'Surfaced from existing system_alert.alert_type=billing_gap_detected: ' || sa.description
  FROM system_alert sa
  WHERE sa.alert_type = 'billing_gap_detected' AND sa.resolved_at IS NULL

  -- ===== BANK REC ==============================================================

  UNION ALL
  -- R11 NEW: statement opening balance != prior period's closing balance
  SELECT 'bank_statement_opening_mismatch', 'high', 'bank_statement_balance', bsb.id::text,
         '/bank-reconciliation', bsb.opening_balance - prior.closing_balance, NULL, bsb.created_at,
         format('bank_account %s: opening balance $%s for period starting %s does not match prior period closing $%s',
                bsb.bank_account_id, bsb.opening_balance, bsb.period_start, prior.closing_balance)
  FROM bank_statement_balance bsb
  JOIN LATERAL (
    SELECT closing_balance FROM bank_statement_balance p
     WHERE p.bank_account_id = bsb.bank_account_id AND p.period_end < bsb.period_start
     ORDER BY p.period_end DESC LIMIT 1
  ) prior ON true
  WHERE bsb.opening_balance IS NOT NULL AND prior.closing_balance IS NOT NULL
    AND round(bsb.opening_balance, 2) <> round(prior.closing_balance, 2)

  UNION ALL
  -- R12 NEW: check or payment edited/voided long after its own date (proxy for
  -- "closed month" — there is no month-close flag in this schema; documented
  -- in docs/ACCOUNTING_EXCEPTIONS_ARCHITECTURE.md section 5).
  SELECT 'late_edit_or_void', 'medium', 'check_register', cr.id::text,
         '/check-register?id=' || cr.id, cr.amount, cr.voided_reason, cr.voided_at,
         format('Check #%s dated %s was voided %s days later', cr.check_number, cr.check_date, cr.voided_at::date - cr.check_date)
  FROM check_register cr
  WHERE cr.voided_at IS NOT NULL AND cr.voided_at::date - cr.check_date > 45

  -- ===== BILLING SETUP (addendum) =============================================

  UNION ALL
  -- R13 NEW: active resident with no active billing profile at all
  SELECT 'resident_no_active_billing_profile', 'high', 'resident', r.id::text,
         '/residents/' || r.id, NULL, NULL, NULL,
         'Active resident has no billing_profile row with status=active'
  FROM resident r
  WHERE r.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM billing_profile bp WHERE bp.resident_id = r.id AND bp.status = 'active')

  UNION ALL
  -- R14 NEW: resident with 0 or >1 primary active billing profile
  SELECT 'billing_profile_primary_count', 'medium', 'resident', r.id::text,
         '/residents/' || r.id, cnt.n, NULL, NULL,
         format('%s active billing_profile rows marked is_primary for this resident (expected exactly 1)', cnt.n)
  FROM resident r
  JOIN (SELECT resident_id, count(*) FILTER (WHERE is_primary) n
          FROM billing_profile WHERE status = 'active' GROUP BY resident_id) cnt
    ON cnt.resident_id = r.id
  WHERE r.status = 'active' AND cnt.n <> 1

  UNION ALL
  -- R15 NEW: active resident's primary profile has recurring billing off
  SELECT 'recurring_billing_disabled', 'medium', 'billing_profile', bp.id::text,
         '/residents/' || bp.resident_id, NULL, NULL, NULL,
         'Primary active billing_profile has recurring_enabled = false'
  FROM billing_profile bp
  JOIN resident r ON r.id = bp.resident_id AND r.status = 'active'
  WHERE bp.status = 'active' AND bp.is_primary AND COALESCE(bp.recurring_enabled, false) = false

  UNION ALL
  -- R16 NEW: MasterCare profile without hold_services required
  SELECT 'mastercare_hold_services_not_required', 'medium', 'billing_profile', bp.id::text,
         '/residents/' || bp.resident_id, NULL, NULL, NULL,
         'MasterCare billing_profile does not have hold_services required'
  FROM billing_profile bp
  JOIN payer_alias pa ON pa.id = bp.payer_alias_id
  WHERE bp.status = 'active' AND (pa.canonical ILIKE '%mastercare%' OR pa.alias ILIKE '%mastercare%')
    AND COALESCE(bp.hold_services, false) = false

  UNION ALL
  -- R17 NEW: profile rate missing/zero, or payer_alias missing
  SELECT 'billing_profile_rate_or_payer_missing', 'high', 'billing_profile', bp.id::text,
         '/residents/' || bp.resident_id, bp.rate_amount, NULL, NULL,
         CASE WHEN bp.payer_alias_id IS NULL THEN 'payer_alias_id is NULL'
              ELSE format('rate_amount is %s', COALESCE(bp.rate_amount::text, 'NULL')) END
  FROM billing_profile bp
  WHERE bp.status = 'active'
    AND (bp.payer_alias_id IS NULL OR bp.rate_amount IS NULL OR bp.rate_amount = 0)

  UNION ALL
  -- R18 NEW: billing start date missing, or later than resident move-in
  SELECT 'billing_start_date_issue', 'medium', 'billing_profile', bp.id::text,
         '/residents/' || bp.resident_id, NULL, NULL, NULL,
         CASE WHEN bp.start_date IS NULL THEN 'start_date is NULL'
              ELSE format('start_date %s is after move_in_date %s', bp.start_date, r.move_in_date) END
  FROM billing_profile bp
  JOIN resident r ON r.id = bp.resident_id
  WHERE bp.status = 'active' AND bp.is_primary
    AND (bp.start_date IS NULL OR (r.move_in_date IS NOT NULL AND bp.start_date > r.move_in_date))

  UNION ALL
  -- R19 REUSED: program authorization missing/expired while billing continues
  SELECT 'authorization_expired_while_billing', COALESCE(sa.severity, 'high'), 'system_alert', sa.id::text,
         COALESCE(sa.action_url, ''), NULL, NULL, sa.triggered_at,
         'Surfaced from existing system_alert.alert_type=' || sa.alert_type || ': ' || sa.description
  FROM system_alert sa
  WHERE sa.alert_type IN ('ils_auth_expiry','medi_cal_renewal_due') AND sa.resolved_at IS NULL

  UNION ALL
  -- R20 NEW: duplicate invoices for same resident + payer + service month
  SELECT 'duplicate_invoice_same_period', 'high', 'accounting_invoice', ai.id::text,
         '/billing-activity?invoice=' || ai.id, ai.total, NULL, ai.created_at,
         format('Duplicate of another invoice for resident %s, payer_alias %s, period %s-%s',
                ai.resident_id, ai.payer_alias_id, ai.period_start, ai.period_end)
  FROM accounting_invoice ai
  WHERE EXISTS (
    SELECT 1 FROM accounting_invoice ai2
     WHERE ai2.id <> ai.id
       AND ai2.resident_id = ai.resident_id
       AND ai2.payer_alias_id IS NOT DISTINCT FROM ai.payer_alias_id
       AND ai2.period_start = ai.period_start AND ai2.period_end = ai.period_end
       AND ai2.status <> 'void')
    AND ai.status <> 'void'

  UNION ALL
  -- R21 NEW: full-month invoice amount != the profile's rate (prorations excluded
  -- via day-count heuristic: only flag when the invoice period spans a full
  -- calendar month, i.e. period_start is the 1st and period_end is month-end)
  SELECT 'invoice_amount_not_full_rate', 'medium', 'accounting_invoice', ai.id::text,
         '/billing-activity?invoice=' || ai.id, ai.total - bp.rate_amount, NULL, ai.created_at,
         format('Full-month invoice total $%s does not match billing_profile rate $%s', ai.total, bp.rate_amount)
  FROM accounting_invoice ai
  JOIN billing_profile bp ON bp.resident_id = ai.resident_id AND bp.is_primary AND bp.status = 'active'
  WHERE ai.status <> 'void'
    AND ai.period_start = date_trunc('month', ai.period_start)::date
    AND ai.period_end = (date_trunc('month', ai.period_start) + interval '1 month - 1 day')::date
    AND bp.rate_amount IS NOT NULL AND bp.rate_type = 'flat'
    AND round(ai.total, 2) <> round(bp.rate_amount, 2)

  ;
END;
$$;
GRANT EXECUTE ON FUNCTION public.accounting_exceptions_scan() TO authenticated;

-- Upsert wrapper: runs the read-only scan, writes findings into
-- accounting_exception. Separate from the scan function so the scan itself
-- stays a pure read (SELECT * FROM accounting_exceptions_scan() works for a
-- live preview with zero writes).
CREATE OR REPLACE FUNCTION public.accounting_exceptions_scan_and_persist()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_count integer := 0;
BEGIN
  IF NOT public._is_accounting_exceptions_leadership() THEN
    RAISE EXCEPTION 'Not authorized to run accounting_exceptions_scan_and_persist()';
  END IF;

  WITH found AS (SELECT * FROM public.accounting_exceptions_scan())
  INSERT INTO public.accounting_exception
    (exception_key, exception_type, severity, entity_type, entity_id, link, amount, entered_by, entered_at, detail)
  SELECT f.exception_type || ':' || f.entity_type || ':' || f.entity_id,
         f.exception_type, f.severity, f.entity_type, f.entity_id, f.link, f.amount, f.entered_by, f.entered_at, f.detail
  FROM found f
  ON CONFLICT (exception_key) DO UPDATE SET
    severity = EXCLUDED.severity,
    detail = EXCLUDED.detail,
    amount = EXCLUDED.amount,
    last_seen_at = now(),
    updated_at = now();
    -- status/resolved_* are deliberately NOT in this SET list: a
    -- resolved/not_an_error row stays resolved even though the condition
    -- still matches and last_seen_at keeps advancing (so "still true but
    -- dismissed" stays visible on the row).

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN (SELECT count(*) FROM public.accounting_exceptions_scan());
END;
$$;
GRANT EXECUTE ON FUNCTION public.accounting_exceptions_scan_and_persist() TO authenticated;

CREATE OR REPLACE FUNCTION public.resolve_accounting_exception(p_id uuid, p_status text, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_actor text;
BEGIN
  IF NOT public._is_accounting_exceptions_leadership() THEN
    RAISE EXCEPTION 'Not authorized to resolve accounting exceptions';
  END IF;
  IF p_status NOT IN ('resolved','not_an_error','open') THEN
    RAISE EXCEPTION 'Invalid status %', p_status;
  END IF;
  SELECT COALESCE(up.display_name, up.email) INTO v_actor FROM user_profile up WHERE up.id = auth.uid();
  UPDATE public.accounting_exception
     SET status = p_status,
         resolved_by = CASE WHEN p_status = 'open' THEN NULL ELSE v_actor END,
         resolved_at = CASE WHEN p_status = 'open' THEN NULL ELSE now() END,
         resolution_note = p_note,
         updated_at = now()
   WHERE id = p_id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.resolve_accounting_exception(uuid, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Corrections-count query: audit_log edits/voids per user per week, for
--    check_register and accounting_payment. Explicit deliverable — this is
--    what audit_log ACTUALLY captures for these tables (see report).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.accounting_corrections_weekly AS
SELECT
  date_trunc('week', al.occurred_at)::date AS week_start,
  al.entity_type,
  al.action,                                   -- 'update' or 'delete' as captured by record_audit_event()
  COALESCE(al.actor_name, al.actor_email, 'System / Automation') AS actor,
  count(*) AS event_count
FROM public.audit_log al
WHERE al.entity_type IN ('check_register','accounting_payment')
  AND al.action IN ('update','delete')
GROUP BY 1,2,3,4
ORDER BY 1 DESC, 5 DESC;

-- ---------------------------------------------------------------------------
-- 4. Attach the audit trigger to check_register (it was NOT attached — live
--    check confirmed only FK/void-cascade triggers exist there before this
--    migration). Without this, void/edit events on checks are invisible to
--    both the exceptions engine's late-edit rule and the corrections view.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_audit_check_register ON public.check_register;
CREATE TRIGGER trg_audit_check_register
AFTER INSERT OR UPDATE OR DELETE ON public.check_register
FOR EACH ROW EXECUTE FUNCTION public.record_audit_event();

-- ---------------------------------------------------------------------------
-- 5. Memo fix — payout_check_memo gains a role parameter so administrator
--    payouts read "administrator payout", not "caregiver payout". Existing
--    3-arg-plus-optional signature is preserved (p_is_admin defaults false)
--    so no call site breaks if it isn't updated in the same release.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.payout_check_memo(
  p_worker text, p_period_start date, p_period_end date, p_llc_id text,
  p_note text DEFAULT NULL, p_is_admin boolean DEFAULT false)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT btrim(
    COALESCE(NULLIF(btrim(p_worker), ''), 'Unnamed worker')
    || CASE WHEN p_is_admin THEN ' — administrator payout ' ELSE ' — caregiver payout ' END
    || CASE
         WHEN p_period_start IS NULL OR p_period_end IS NULL THEN '(pay period not recorded)'
         ELSE to_char(p_period_start, 'MM/DD/YYYY') || '–' || to_char(p_period_end, 'MM/DD/YYYY')
       END
    || ' — ' || public.payout_llc_label(p_llc_id)
    || COALESCE(' — ' || NULLIF(btrim(p_note), ''), ''));
$$;
GRANT EXECUTE ON FUNCTION public.payout_check_memo(text, date, date, text, text, boolean) TO authenticated;

-- Helper: is this staff record an administrator (care_home_director, licensee,
-- stationed_administrator per staff_role_assignment.staff_role) rather than a
-- caregiver? Used by the RPC call sites below.
CREATE OR REPLACE FUNCTION public.staff_is_administrator(p_staff_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1 FROM staff_role_assignment sra
     WHERE sra.staff_id = p_staff_id
       AND sra.status = 'active'
       AND sra.staff_role IN ('care_home_director','licensee','stationed_administrator')
  );
$$;
GRANT EXECUTE ON FUNCTION public.staff_is_administrator(uuid) TO authenticated;
