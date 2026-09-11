-- Fix accounting_exceptions_scan(): payer_alias has no `name` column. The
-- MasterCare hold-services rule (R16) referenced pa.name, which does not
-- exist on payer_alias (columns are `canonical` and `alias`). This CREATE OR
-- REPLACE is otherwise identical to the accounting_exceptions_engine
-- migration's version of the function — only the MasterCare predicate
-- changes, from `pa.name ILIKE '%mastercare%'` to
-- `(pa.canonical ILIKE '%mastercare%' OR pa.alias ILIKE '%mastercare%')`.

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
  SELECT 'check_outstanding_over_30_days', 'medium', 'check_register', cr.id::text,
         '/check-register?id=' || cr.id, cr.amount, NULL, cr.created_at,
         format('Check #%s dated %s has been outstanding %s days', cr.check_number, cr.check_date, v_today - cr.check_date)
  FROM check_register cr
  WHERE cr.status = 'outstanding' AND cr.check_date < v_today - 30

  UNION ALL
  SELECT 'uncategorized_expense_category', 'low', 'check_register', cr.id::text,
         '/check-register?id=' || cr.id, cr.amount, NULL, cr.created_at,
         format('Check #%s is coded to 999 Uncategorized / Unknown', cr.check_number)
  FROM check_register cr
  WHERE cr.category_id = '3c326431-c3c3-438c-9ab0-56217aa8921a'
    AND cr.status <> 'void'

  UNION ALL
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

  UNION ALL
  SELECT 'payment_no_bank_deposit', COALESCE(sa.severity, 'medium'), 'system_alert', sa.id::text,
         COALESCE(sa.action_url, ''), NULL, NULL, sa.triggered_at,
         'Surfaced from existing system_alert.alert_type=paid_without_payment_record: ' || sa.description
  FROM system_alert sa
  WHERE sa.alert_type = 'paid_without_payment_record' AND sa.resolved_at IS NULL

  UNION ALL
  SELECT 'billing_gap', COALESCE(sa.severity, 'medium'), 'system_alert', sa.id::text,
         COALESCE(sa.action_url, ''), NULL, NULL, sa.triggered_at,
         'Surfaced from existing system_alert.alert_type=billing_gap_detected: ' || sa.description
  FROM system_alert sa
  WHERE sa.alert_type = 'billing_gap_detected' AND sa.resolved_at IS NULL

  UNION ALL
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
  SELECT 'late_edit_or_void', 'medium', 'check_register', cr.id::text,
         '/check-register?id=' || cr.id, cr.amount, cr.voided_reason, cr.voided_at,
         format('Check #%s dated %s was voided %s days later', cr.check_number, cr.check_date, cr.voided_at::date - cr.check_date)
  FROM check_register cr
  WHERE cr.voided_at IS NOT NULL AND cr.voided_at::date - cr.check_date > 45

  UNION ALL
  SELECT 'resident_no_active_billing_profile', 'high', 'resident', r.id::text,
         '/residents/' || r.id, NULL, NULL, NULL,
         'Active resident has no billing_profile row with status=active'
  FROM resident r
  WHERE r.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM billing_profile bp WHERE bp.resident_id = r.id AND bp.status = 'active')

  UNION ALL
  SELECT 'billing_profile_primary_count', 'medium', 'resident', r.id::text,
         '/residents/' || r.id, cnt.n, NULL, NULL,
         format('%s active billing_profile rows marked is_primary for this resident (expected exactly 1)', cnt.n)
  FROM resident r
  JOIN (SELECT resident_id, count(*) FILTER (WHERE is_primary) n
          FROM billing_profile WHERE status = 'active' GROUP BY resident_id) cnt
    ON cnt.resident_id = r.id
  WHERE r.status = 'active' AND cnt.n <> 1

  UNION ALL
  SELECT 'recurring_billing_disabled', 'medium', 'billing_profile', bp.id::text,
         '/residents/' || bp.resident_id, NULL, NULL, NULL,
         'Primary active billing_profile has recurring_enabled = false'
  FROM billing_profile bp
  JOIN resident r ON r.id = bp.resident_id AND r.status = 'active'
  WHERE bp.status = 'active' AND bp.is_primary AND COALESCE(bp.recurring_enabled, false) = false

  UNION ALL
  SELECT 'mastercare_hold_services_not_required', 'medium', 'billing_profile', bp.id::text,
         '/residents/' || bp.resident_id, NULL, NULL, NULL,
         'MasterCare billing_profile does not have hold_services required'
  FROM billing_profile bp
  JOIN payer_alias pa ON pa.id = bp.payer_alias_id
  WHERE bp.status = 'active' AND (pa.canonical ILIKE '%mastercare%' OR pa.alias ILIKE '%mastercare%')
    AND COALESCE(bp.hold_services, false) = false

  UNION ALL
  SELECT 'billing_profile_rate_or_payer_missing', 'high', 'billing_profile', bp.id::text,
         '/residents/' || bp.resident_id, bp.rate_amount, NULL, NULL,
         CASE WHEN bp.payer_alias_id IS NULL THEN 'payer_alias_id is NULL'
              ELSE format('rate_amount is %s', COALESCE(bp.rate_amount::text, 'NULL')) END
  FROM billing_profile bp
  WHERE bp.status = 'active'
    AND (bp.payer_alias_id IS NULL OR bp.rate_amount IS NULL OR bp.rate_amount = 0)

  UNION ALL
  SELECT 'billing_start_date_issue', 'medium', 'billing_profile', bp.id::text,
         '/residents/' || bp.resident_id, NULL, NULL, NULL,
         CASE WHEN bp.start_date IS NULL THEN 'start_date is NULL'
              ELSE format('start_date %s is after move_in_date %s', bp.start_date, r.move_in_date) END
  FROM billing_profile bp
  JOIN resident r ON r.id = bp.resident_id
  WHERE bp.status = 'active' AND bp.is_primary
    AND (bp.start_date IS NULL OR (r.move_in_date IS NOT NULL AND bp.start_date > r.move_in_date))

  UNION ALL
  SELECT 'authorization_expired_while_billing', COALESCE(sa.severity, 'high'), 'system_alert', sa.id::text,
         COALESCE(sa.action_url, ''), NULL, NULL, sa.triggered_at,
         'Surfaced from existing system_alert.alert_type=' || sa.alert_type || ': ' || sa.description
  FROM system_alert sa
  WHERE sa.alert_type IN ('ils_auth_expiry','medi_cal_renewal_due') AND sa.resolved_at IS NULL

  UNION ALL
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
