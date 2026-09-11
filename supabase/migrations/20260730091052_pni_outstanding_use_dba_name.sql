-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.get_pni_outstanding(p_min_owed numeric DEFAULT 0.01)
RETURNS TABLE (
  resident_id uuid,
  resident_name text,
  resident_status text,
  discharge_date date,
  llc_id text,
  llc_name text,
  facility_id uuid,
  facility_name text,
  home_number text,
  purchases numeric,
  deposits numeric,
  written_off numeric,
  non_reimbursable numeric,
  owed numeric,
  oldest_open_date date,
  age_days integer,
  aging_bucket text,
  last_txn_date date,
  last_statement_date date,
  last_statement_status text,
  open_statement_count integer,
  recipient_email text,
  needs_statement boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fix$
WITH agg AS (
  SELECT t.resident_id,
    SUM(CASE WHEN t.txn_type = 'purchase' AND COALESCE(t.reimbursable, true) AND t.written_off_at IS NULL THEN t.amount ELSE 0 END) AS purchases,
    SUM(CASE WHEN t.txn_type = 'deposit' THEN t.amount ELSE 0 END) AS deposits,
    SUM(CASE WHEN t.txn_type = 'purchase' AND t.written_off_at IS NOT NULL THEN t.amount ELSE 0 END) AS written_off,
    SUM(CASE WHEN t.txn_type = 'purchase' AND COALESCE(t.reimbursable, true) = false THEN t.amount ELSE 0 END) AS non_reimbursable,
    MIN(CASE WHEN t.txn_type = 'purchase' AND COALESCE(t.reimbursable, true) AND t.written_off_at IS NULL THEN t.transaction_date END) AS oldest_open_date,
    MAX(t.transaction_date) AS last_txn_date
  FROM pni_transaction t
  WHERE t.voided_at IS NULL AND t.deleted_at IS NULL
  GROUP BY t.resident_id
),
stmt AS (
  SELECT s.resident_id,
    MAX(s.statement_date) AS last_statement_date,
    COUNT(*) FILTER (WHERE s.status = 'ready_to_send')::int AS open_statement_count
  FROM pni_statement s
  GROUP BY s.resident_id
),
stmt_last AS (
  SELECT DISTINCT ON (s.resident_id) s.resident_id, s.status
  FROM pni_statement s
  ORDER BY s.resident_id, s.statement_date DESC, s.created_at DESC
),
loc AS (
  SELECT DISTINCT ON (a.resident_id)
    a.resident_id, f.id AS facility_id, f.name AS facility_name, f.home_number, f.llc_id
  FROM assignment a
  JOIN bed b ON b.id = a.bed_id
  JOIN room rm ON rm.id = b.room_id
  JOIN facility f ON f.id = rm.facility_id
  ORDER BY a.resident_id, (a.end_date IS NULL) DESC, a.start_date DESC
)
SELECT
  r.id,
  btrim(r.first_name || ' ' || r.last_name),
  r.status,
  r.discharge_date,
  COALESCE(loc.llc_id, rf.llc_id, r.llc_id),
  COALESCE(NULLIF(btrim(l.dba_name), ''), l.name),
  COALESCE(loc.facility_id, rf.id),
  COALESCE(loc.facility_name, rf.name),
  COALESCE(loc.home_number, rf.home_number),
  ROUND(a.purchases, 2),
  ROUND(a.deposits, 2),
  ROUND(a.written_off, 2),
  ROUND(a.non_reimbursable, 2),
  ROUND(a.purchases - a.deposits, 2),
  a.oldest_open_date,
  (CURRENT_DATE - a.oldest_open_date)::int,
  CASE
    WHEN a.oldest_open_date IS NULL THEN 'n/a'
    WHEN CURRENT_DATE - a.oldest_open_date <= 30 THEN '0-30'
    WHEN CURRENT_DATE - a.oldest_open_date <= 60 THEN '31-60'
    WHEN CURRENT_DATE - a.oldest_open_date <= 90 THEN '61-90'
    ELSE '90+'
  END,
  a.last_txn_date,
  stmt.last_statement_date,
  stmt_last.status,
  COALESCE(stmt.open_statement_count, 0),
  r.responsible_party_email,
  (stmt.last_statement_date IS NULL OR a.last_txn_date > stmt.last_statement_date)
FROM agg a
JOIN resident r ON r.id = a.resident_id
LEFT JOIN loc ON loc.resident_id = a.resident_id
LEFT JOIN facility rf ON rf.id = r.assigned_facility_id
LEFT JOIN llc l ON l.llc_id = COALESCE(loc.llc_id, rf.llc_id, r.llc_id)
LEFT JOIN stmt ON stmt.resident_id = a.resident_id
LEFT JOIN stmt_last ON stmt_last.resident_id = a.resident_id
WHERE COALESCE(r.is_soft_deleted, false) = false
  AND (a.purchases - a.deposits) >= p_min_owed
ORDER BY (a.purchases - a.deposits) DESC;
$fix$;
