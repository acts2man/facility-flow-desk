CREATE OR REPLACE FUNCTION public.run_collections_automation()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_today               date    := (now() at time zone 'America/Los_Angeles')::date;
  v_cases_created       integer := 0;
  v_cases_updated       integer := 0;
  v_residents_evaluated integer := 0;
  v_invoices_considered integer := 0;
  v_existing_id         uuid;
  v_days                integer;
  v_bucket              text;
  v_priority            text;
  r                     record;
BEGIN
  -- Per-resident rollup of qualifying OVERDUE invoices. The CTE computes the
  -- corrected per-invoice due date, keeps only overdue rows, then groups by
  -- resident while carrying the OLDEST overdue invoice's attribution
  -- (llc/facility/payer) via a row_number() pick.
  FOR r IN
    WITH inv AS (
      SELECT
        ai.id,
        ai.resident_id,
        ai.llc_id,
        ai.facility_id,
        ai.payer_alias_id,
        coalesce(ai.balance, 0)             AS balance,
        ai.date::date                       AS inv_date,
        -- terms_days: the invoice's own net_NN wins; else the payer-alias chain.
        -- A non-null but unrecognized terms value falls through to the alias
        -- chain too (same as NULL/blank), matching the operator spec's intent.
        CASE
          WHEN ai.terms ILIKE 'net_15' THEN 15
          WHEN ai.terms ILIKE 'net_30' THEN 30
          WHEN ai.terms ILIKE 'net_45' THEN 45
          ELSE CASE
                 WHEN pa.canonical ILIKE '%recuperative%' THEN 45
                 WHEN pa.payment_terms_days IS NOT NULL    THEN pa.payment_terms_days
                 ELSE 30
               END
        END                                 AS terms_days,
        coalesce(pa.grace_period_days, 5)   AS grace_days,
        coalesce(pa.alias, 'Unknown Payer') AS payer_name
      FROM accounting_invoice ai
      LEFT JOIN payer_alias pa ON pa.id = ai.payer_alias_id
      WHERE ai.resident_id IS NOT NULL
        AND ai.date IS NOT NULL
        AND (ai.status IS NULL OR ai.status NOT IN ('paid','void','voided'))
        AND ai.invoice_type IS DISTINCT FROM 'credit_memo'
        AND coalesce(ai.balance, 0) > 0
        AND coalesce(ai.is_soft_deleted, false) = false
        AND (ai.collections_hold_until IS NULL OR ai.collections_hold_until < v_today)
    ),
    overdue AS (
      SELECT inv.*,
             (inv.inv_date + (inv.terms_days + inv.grace_days)) AS computed_due_date
      FROM inv
      WHERE (inv.inv_date + (inv.terms_days + inv.grace_days)) < v_today
    ),
    ranked AS (
      SELECT o.*,
             row_number() OVER (
               PARTITION BY o.resident_id
               ORDER BY o.computed_due_date ASC, o.id ASC
             ) AS rn
      FROM overdue o
    ),
    per_resident AS (
      SELECT
        o.resident_id,
        sum(o.balance)           AS total_balance,
        min(o.computed_due_date) AS oldest_due_date,
        count(*)                 AS invoice_count
      FROM overdue o
      GROUP BY o.resident_id
    )
    SELECT
      pr.resident_id,
      pr.total_balance,
      pr.oldest_due_date,
      pr.invoice_count,
      oldest.llc_id,
      oldest.facility_id,
      oldest.payer_alias_id,
      oldest.payer_name
    FROM per_resident pr
    JOIN ranked oldest
      ON oldest.resident_id = pr.resident_id
     AND oldest.rn = 1
  LOOP
    v_residents_evaluated := v_residents_evaluated + 1;
    v_invoices_considered := v_invoices_considered + r.invoice_count;

    -- Aging bucket from the OLDEST overdue invoice (most days past due = worst
    -- bucket). Thresholds ported verbatim from getAgingBucket() (entry.ts:27-32).
    v_days := (v_today - r.oldest_due_date);
    v_bucket := CASE
      WHEN v_days < 0    THEN 'current'
      WHEN v_days <= 30  THEN '0-30'
      WHEN v_days <= 60  THEN '31-60'
      WHEN v_days <= 90  THEN '61-90'
      WHEN v_days <= 120 THEN '91-120'
      ELSE                    '120+'
    END;

    -- Priority ported verbatim from getInitialPriority() (entry.ts:36-41),
    -- applied to the resident-summed balance + worst bucket.
    v_priority := CASE
      WHEN v_bucket = 'current' THEN 'low'
      WHEN v_bucket = '0-30'    THEN CASE WHEN r.total_balance > 5000 THEN 'high' ELSE 'medium' END
      WHEN v_bucket = '31-60'   THEN 'high'
      ELSE                           'critical'
    END;

    -- One case per resident. Update the resident's most-recent ACTIVE case if
    -- one exists (rollup fields ONLY), else create a fresh one. Human-worked
    -- fields are never touched on update.
    SELECT cc.id
      INTO v_existing_id
    FROM collection_case cc
    WHERE cc.resident_id = r.resident_id
      AND cc.status = 'active'
    ORDER BY cc.created_at DESC NULLS LAST, cc.id DESC
    LIMIT 1;

    IF v_existing_id IS NULL THEN
      INSERT INTO collection_case (
        resident_id, llc_id, facility_id, payer_alias_id, payer_name,
        status, priority, aging_bucket, balance_due, oldest_due_date,
        opened_at, last_activity_at, notes
      )
      VALUES (
        r.resident_id, r.llc_id, r.facility_id, r.payer_alias_id, r.payer_name,
        'active', v_priority, v_bucket, r.total_balance, r.oldest_due_date,
        now(), now(),
        'Auto-created by collections automation on ' || to_char(v_today, 'YYYY-MM-DD')
      );
      v_cases_created := v_cases_created + 1;
    ELSE
      UPDATE collection_case
         SET balance_due     = r.total_balance,
             oldest_due_date = r.oldest_due_date,
             aging_bucket    = v_bucket,
             priority        = v_priority,
             updated_at      = now()
       WHERE id = v_existing_id;
      v_cases_updated := v_cases_updated + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success',             true,
    'as_of_date',          v_today,
    'residents_evaluated', v_residents_evaluated,
    'invoices_considered', v_invoices_considered,
    'cases_created',       v_cases_created,
    'cases_updated',       v_cases_updated,
    'ran_at',              now()
  );
END $function$
