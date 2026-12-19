-- Payee matcher fix — before/after report on LIVE data. READ-ONLY.
--
-- Runs the CURRENT live find_payee_matches() over every pending debit row
-- on every LLC (same row filter as run_payee_auto_match's scan, without its
-- LIMIT 5000), then loads the new function bodies from
--   supabase/migrations/20261031220030_payee_matcher_chase_orig_interco_recipient_tail.sql
-- INSIDE THIS TRANSACTION, runs them again, prints the difference, and
-- ROLLS BACK. Nothing is committed: the function replacement, the temp
-- tables and the request.jwt.claims setting all disappear at ROLLBACK.
-- No table row is inserted, updated or deleted (find_payee_matches only
-- reads; run_payee_auto_match is never called).
--
-- Run (psql, from the repo root):
--   psql "$DB" -v ON_ERROR_STOP=1 -f supabase/tests/payee_matching/01_matcher_fix_rollback_report.sql
-- Through the Supabase MCP, paste the migration body where the \ir line is.
--
-- Buckets per row:
--   confident    - would be auto-applied by the scan
--   blocked      - "confident" but to an intercompany vendor, so the scan's
--                  intercompany_vendor_blocked guard would refuse it
--   needs_review - user must pick
--   unmatched    - no match
--   excluded     - card / ATM / fee / returned item (never a payee match)

BEGIN;

-- find_payee_matches() checks has_finance_access() (auth.uid()); act as the
-- oldest active platform admin for the length of this transaction only.
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', (SELECT id FROM user_profile WHERE is_active AND role = 'admin' ORDER BY created_at LIMIT 1),
    'role', 'authenticated')::text,
  true);

CREATE TEMP TABLE _pm_scope ON COMMIT DROP AS
SELECT bt.id, bt.llc_id, bt.transaction_date, bt.amount, bt.description
FROM bank_transaction bt
WHERE bt.status = 'pending_coding'
  AND (bt.direction = 'debit' OR (bt.direction IS NULL AND bt.amount < 0))
  AND bt.payee_vendor_id IS NULL;

CREATE TEMP TABLE _pm_before ON COMMIT DROP AS
SELECT s.id, public.find_payee_matches(s.id) AS m FROM _pm_scope s;

-- ── load the new logic (rolled back below) ──────────────────────────────
\ir ../../migrations/20261031220030_payee_matcher_chase_orig_interco_recipient_tail.sql

CREATE TEMP TABLE _pm_after ON COMMIT DROP AS
SELECT s.id, public.find_payee_matches(s.id) AS m FROM _pm_scope s;

CREATE TEMP VIEW _pm_cmp AS
WITH lab AS (
  SELECT x.side, x.id, x.m,
         CASE
           WHEN x.m->>'state' = 'confident' AND COALESCE(v.is_intercompany, false) THEN 'blocked'
           ELSE COALESCE(x.m->>'state', 'null')
         END AS bucket,
         CASE
           WHEN x.m->>'state' = 'confident' AND x.m->>'apply_disbursement_entry' IS NOT NULL
             THEN 'payout: ' || COALESCE(de.staff_name, x.m->>'apply_disbursement_entry')
           WHEN x.m->>'state' = 'confident'
             THEN COALESCE(v.name, x.m->>'apply_vendor')
           WHEN x.m->>'state' = 'needs_review'
             THEN 'pick one of: ' || (SELECT string_agg(e, ' | ') FROM jsonb_array_elements_text(x.m->'candidate_vendor_names') e)
           ELSE NULL
         END AS payee
  FROM (
    SELECT 'before'::text AS side, id, m FROM _pm_before
    UNION ALL
    SELECT 'after', id, m FROM _pm_after
  ) x
  LEFT JOIN vendor v ON v.id = NULLIF(x.m->>'apply_vendor', '')::uuid
  LEFT JOIN disbursement_entry de ON de.id = NULLIF(x.m->>'apply_disbursement_entry', '')::uuid
)
SELECT s.id, s.llc_id, s.transaction_date, s.amount, s.description,
       b.bucket AS old_bucket, b.m->>'mechanism' AS old_mechanism, b.payee AS old_payee,
       a.bucket AS new_bucket, a.m->>'mechanism' AS new_mechanism, a.payee AS new_payee,
       b.m->>'cleaned_memo' AS old_memo, a.m->>'cleaned_memo' AS new_memo,
       (   b.bucket IS DISTINCT FROM a.bucket
        OR b.m->'apply_vendor' IS DISTINCT FROM a.m->'apply_vendor'
        OR b.m->'apply_register' IS DISTINCT FROM a.m->'apply_register'
        OR b.m->'apply_disbursement_entry' IS DISTINCT FROM a.m->'apply_disbursement_entry'
        OR b.m->'candidate_vendor_ids' IS DISTINCT FROM a.m->'candidate_vendor_ids') AS changed
FROM _pm_scope s
JOIN lab b ON b.id = s.id AND b.side = 'before'
JOIN lab a ON a.id = s.id AND a.side = 'after';

-- 1) Before/after counts per LLC
SELECT llc_id,
       count(*)                                          AS rows,
       count(*) FILTER (WHERE old_bucket = 'confident')    AS confident_before,
       count(*) FILTER (WHERE new_bucket = 'confident')    AS confident_after,
       count(*) FILTER (WHERE old_bucket = 'needs_review') AS needs_review_before,
       count(*) FILTER (WHERE new_bucket = 'needs_review') AS needs_review_after,
       count(*) FILTER (WHERE old_bucket = 'unmatched')    AS unmatched_before,
       count(*) FILTER (WHERE new_bucket = 'unmatched')    AS unmatched_after,
       count(*) FILTER (WHERE old_bucket = 'blocked')      AS blocked_before,
       count(*) FILTER (WHERE new_bucket = 'blocked')      AS blocked_after,
       count(*) FILTER (WHERE old_bucket = 'excluded')     AS excluded_before,
       count(*) FILTER (WHERE new_bucket = 'excluded')     AS excluded_after,
       count(*) FILTER (WHERE changed)                     AS rows_changed
FROM _pm_cmp
GROUP BY ROLLUP (llc_id)
ORDER BY llc_id NULLS LAST;

-- 2) Every row whose match result changes
SELECT llc_id, transaction_date, amount, description,
       old_bucket || COALESCE(' / ' || old_mechanism, '') AS old_result, old_payee,
       new_bucket || COALESCE(' / ' || new_mechanism, '') AS new_result, new_payee,
       new_memo
FROM _pm_cmp
WHERE changed
ORDER BY llc_id, old_bucket, new_bucket, description;

ROLLBACK;
