-- Migration: run_collections_automation RPC (daily overdue -> collection_case sweep)
-- =============================================================================
-- Purpose
--   Restore the "Daily Collections Automation" backend that scans overdue
--   invoices and creates/updates one collection_case per resident. The original
--   Base44 Deno function (base44/functions/collectionsAutomation/entry.ts) was
--   DELETED in the Base44->Supabase migration (commit 9877260) and never ported,
--   so collection_case / collection_effort have sat empty even though overdue
--   invoices exist and past-due alerts (computed client-side) keep firing.
--
--   This is a SECURITY DEFINER Postgres function so it can be invoked on demand
--   now (supervised backfill) and scheduled via pg_cron later (NOT in this file).
--
-- Ported logic (quoted from the deleted entry.ts so the parity is auditable)
--   Overdue DECISION uses the CORRECTED formula (NOT invoice.due_date):
--       base date = accounting_invoice.date
--       terms_days: net_15/net_30/net_45 parsed from invoice.terms; else the
--                   payer-alias chain (recuperative -> 45, else
--                   payer_alias.payment_terms_days, else 30)
--       grace_days: payer_alias.grace_period_days, else 5
--       overdue when:  date + (terms_days + grace_days) < current_date
--
--   getAgingBucket() (entry.ts:27-32) -- thresholds reproduced verbatim:
--       days < 0   -> 'current'      days <= 90  -> '61-90'
--       days <= 30 -> '0-30'         days <= 120 -> '91-120'
--       days <= 60 -> '31-60'        else        -> '120+'
--   (These labels match the live UI: FinanceReports AGING_BUCKETS and
--    CollectionCaseList AGING_BUCKET_WEIGHT.)
--
--   getInitialPriority(balance, bucket) (entry.ts:36-41) -- reproduced verbatim:
--       'current'/none -> 'low'
--       '0-30'         -> balance > 5000 ? 'high' : 'medium'
--       '31-60'        -> 'high'
--       else (61+)     -> 'critical'
--
-- Differences from the deleted function (intentional, per the live schema/spec)
--   * Writes the LIVE collection_case schema. The old write fields invoice_id,
--     amount_owed and invoice_due_date no longer exist and are NOT written.
--   * One case per RESIDENT, resident-SUMMED: balance_due = SUM(overdue balance);
--     oldest_due_date = MIN(computed due date); aging_bucket/priority derived from
--     the OLDEST (worst) overdue invoice. The old code stored a single invoice's
--     balance at creation (which is exactly why syncCollectionBalanceFromInvoices
--     had to exist).
--   * On an EXISTING active case it refreshes ONLY the rollup fields
--     (balance_due, oldest_due_date, aging_bucket, priority, updated_at) and never
--     overwrites human-worked fields (collector, next_follow_up_date,
--     last_attempt_date, last_attempt_method, attempt_count, notes, status).
--   * Does NOT monitor PromiseToPay (kept/broken), does NOT log collection_effort
--     rows, and does NOT auto-close cases -- those were separate concerns and are
--     out of scope for this restore.
--
-- Invoice filters (excluded from consideration)
--   status IN ('paid','void','voided'); invoice_type = 'credit_memo';
--   coalesce(balance,0) <= 0; is_soft_deleted = true;
--   collections_hold_until IS NOT NULL AND collections_hold_until >= current_date.
--
-- Deploy
--   1. Apply this whole file to Supabase (psql / SQL editor / migration runner).
--      The PRE-FLIGHT block self-aborts if the live schema is missing any column
--      this function reads or writes -- nothing is created until it passes.
--   2. Supervised backfill (manual):  select * from run_collections_automation();
--      Inspect the returned counts, then spot-check collection_case rows.
--   3. Schedule LATER, separately (see the commented pg_cron example at the end).
-- =============================================================================

-- == PRE-FLIGHT: verify every column this function reads/writes actually exists =
-- collection_case columns oldest_due_date / opened_at are not referenced by the
-- frontend, so this enforces the operator-provided live schema at DEPLOY time
-- rather than letting the function fail mid-run. If anything is missing the whole
-- migration aborts here and nothing is created.
DO $$
DECLARE
  v_missing text;
BEGIN
  SELECT string_agg(req.t || '.' || req.c, ', ' ORDER BY req.t, req.c)
    INTO v_missing
  FROM (VALUES
    -- collection_case (written)
    ('collection_case','resident_id'),
    ('collection_case','llc_id'),
    ('collection_case','facility_id'),
    ('collection_case','payer_alias_id'),
    ('collection_case','payer_name'),
    ('collection_case','status'),
    ('collection_case','priority'),
    ('collection_case','aging_bucket'),
    ('collection_case','balance_due'),
    ('collection_case','oldest_due_date'),
    ('collection_case','opened_at'),
    ('collection_case','last_activity_at'),
    ('collection_case','notes'),
    ('collection_case','created_at'),
    ('collection_case','updated_at'),
    -- accounting_invoice (read)
    ('accounting_invoice','resident_id'),
    ('accounting_invoice','llc_id'),
    ('accounting_invoice','facility_id'),
    ('accounting_invoice','payer_alias_id'),
    ('accounting_invoice','date'),
    ('accounting_invoice','terms'),
    ('accounting_invoice','status'),
    ('accounting_invoice','invoice_type'),
    ('accounting_invoice','balance'),
    ('accounting_invoice','is_soft_deleted'),
    ('accounting_invoice','collections_hold_until'),
    -- payer_alias (read)
    ('payer_alias','canonical'),
    ('payer_alias','payment_terms_days'),
    ('payer_alias','grace_period_days'),
    ('payer_alias','alias')
  ) AS req(t, c)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns ic
    WHERE ic.table_schema = 'public'
      AND ic.table_name   = req.t
      AND ic.column_name  = req.c
  );

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION
      'run_collections_automation pre-flight FAILED: missing column(s): %', v_missing;
  END IF;
END $$;

-- == RPC: run_collections_automation ==========================================
CREATE OR REPLACE FUNCTION public.run_collections_automation()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today               date    := current_date;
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
END $$;

-- Run as the function owner (DEFINER) so the cross-resident scan + writes are not
-- blocked by row-level security; the app invokes this as an authenticated user
-- (gating to admins is enforced at the app/UI layer, matching the other admin
-- RPCs in this codebase). pg_cron / SQL-editor / service_role runs have no JWT.
GRANT EXECUTE ON FUNCTION public.run_collections_automation() TO authenticated, service_role;

COMMENT ON FUNCTION public.run_collections_automation() IS
  'Daily collections sweep: scans overdue accounting_invoice rows (date + terms + '
  'grace < today) and creates one active collection_case per resident '
  '(resident-summed balance_due, oldest computed due date, worst aging_bucket, '
  'ported priority), refreshing ONLY rollup fields on an existing active case '
  'without touching human-worked fields. Restores the deleted Base44 '
  'collectionsAutomation (entry.ts @ 9877260^). Returns jsonb summary counts. '
  'No PTP/effort writes, no auto-close. Invoke: select * from run_collections_automation();';

-- == Scheduling (NOT enabled here -- run manually & verify first) ==============
-- After a supervised run is verified, enable a daily schedule SEPARATELY, e.g.
-- (early-morning Pacific; pick the time/UTC offset to match the other jobs):
--   select cron.schedule(
--     'daily-collections-automation',
--     '30 12 * * *',                          -- example only; choose real time
--     $$select public.run_collections_automation()$$
--   );
