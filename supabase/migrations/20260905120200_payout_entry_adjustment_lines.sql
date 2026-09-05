-- ============================================================================
-- Show the adjustment, not just the number — on the payout run and on the
-- Contractor Payment Statement.
--
-- ── WHAT WAS MISSING ────────────────────────────────────────────────────────
-- disbursement_entry carries adjustments_total: one signed figure. Both readers
-- return it and both screens print it, so a worker's line says "−$26.96" and
-- nothing else. Nobody can check that. Which ride? Which day? Now that an
-- adjustment can carry a service_date, the answer exists and is simply not
-- being handed to the screen.
--
-- ── ONE HELPER, TWO READERS ─────────────────────────────────────────────────
-- payout_adjustment_lines() returns the adjustments a given batch applied for
-- one (worker, company), each with its service_date. It is keyed on
-- applied_batch_id — the link generate_disbursement_batch writes and
-- payout_run_discard reads — so a line is attributed to the run that actually
-- consumed it and to no other.
--
-- ── WHICH ENTRY CARRIES THEM ────────────────────────────────────────────────
-- PASS 3 of generate_disbursement_batch folds a worker's whole adjustment total
-- onto ONE anchor entry per (staff, llc) and leaves the others at zero. Hanging
-- the detail on every entry of that pair would print the same Lyft ride against
-- two homes. The anchor is identified the way the run itself identifies it:
-- the entry carrying a non-zero adjustments_total, falling back to the highest
-- gross when a set of adjustments happens to net to zero (a +$50 and a −$50 in
-- the same period, which PASS 3 still consumes).
--
-- ── WHAT DOES NOT MOVE ──────────────────────────────────────────────────────
-- Both functions are carried over verbatim — every existing column keeps its
-- name, type and position, both keep SECURITY DEFINER and their authorization
-- guard, and no money is recomputed. adjustment_lines is APPENDED, so a caller
-- reading by name or by position is unaffected.
--
-- ⚠️ CREATE OR REPLACE cannot change a return type. Both are DROPPED by their
-- exact signature first; the DROP takes the ACL, so the grants are re-issued.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The helper
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.payout_adjustment_lines(
  p_batch_id uuid,
  p_staff_id uuid,
  p_llc_id   text
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id',              a.id,
           'description',     a.description,
           'amount',          a.amount,
           'adjustment_type', a.adjustment_type,
           'service_date',    a.service_date,
           'period_start',    a.period_start,
           'period_end',      a.period_end,
           'days_count',      a.days_count)
         ORDER BY a.service_date NULLS LAST, a.created_at), '[]'::jsonb)
    FROM staff_payroll_adjustment a
   WHERE a.applied_batch_id = p_batch_id
     AND a.staff_id = p_staff_id
     AND a.llc_id   = p_llc_id;
$$;

COMMENT ON FUNCTION public.payout_adjustment_lines(uuid, uuid, text) IS
  'The individual staff_payroll_adjustment rows one payout run applied for one '
  '(worker, paying company), each with its service_date — the detail behind '
  'disbursement_entry.adjustments_total. Keyed on applied_batch_id, the link '
  'generate_disbursement_batch writes, so a line belongs to the run that '
  'consumed it and to no other.';

GRANT EXECUTE ON FUNCTION public.payout_adjustment_lines(uuid, uuid, text) TO authenticated, service_role;


-- ---------------------------------------------------------------------------
-- 2. get_payout_run_entries — the payout run's own table
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_payout_run_entries(uuid);

CREATE FUNCTION public.get_payout_run_entries(p_batch_id uuid)
RETURNS TABLE (
  entry_id           uuid,
  staff_id           uuid,
  staff_name         text,
  facility_name      text,
  llc_id             text,
  llc_name           text,
  pay_basis          text,
  rate               numeric,
  days_worked        numeric,
  gross_disbursement numeric,
  adjustments_total  numeric,
  net_disbursement   numeric,
  default_method     text,
  payment_method     text,
  paid_date          date,
  payment_reference  text,
  payment_status     text,
  payment_note       text,
  paid_at            timestamptz,
  paid_by_name       text,
  vendor_id          uuid,
  vendor_name        text,
  facility_id            uuid,
  voided_at              timestamptz,
  voided_reason          text,
  reissued_from_entry_id uuid,
  check_register_id      uuid,
  check_number           text,
  check_status           text,
  contractor_payment_id  uuid,
  bank_account_id        uuid,
  bank_account_label     text,
  bank_accounts          jsonb,
  -- APPENDED. The adjustments folded into this line, each with its
  -- service_date. '[]' on every entry that is not the anchor for its
  -- (worker, company) pair, and on every anchor with nothing to show.
  adjustment_lines       jsonb
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to view the payout run';
  END IF;

  RETURN QUERY
  WITH anchor AS (
    -- One anchor per (worker, company): the entry PASS 3 wrote the total onto.
    SELECT de2.id,
           row_number() OVER (
             PARTITION BY de2.staff_id, de2.llc_id
             ORDER BY (COALESCE(de2.adjustments_total, 0) <> 0) DESC,
                      de2.gross_disbursement DESC NULLS LAST,
                      de2.created_at) AS rn
      FROM disbursement_entry de2
     WHERE de2.batch_id = p_batch_id
  )
  SELECT
    de.id, de.staff_id,
    COALESCE(NULLIF(btrim(de.staff_name), ''),
             NULLIF(btrim(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')), '')),
    f.name,
    de.llc_id, COALESCE(l.name, de.llc_id),
    de.pay_basis, de.rate, de.days_worked,
    de.gross_disbursement, de.adjustments_total, de.net_disbursement,
    s.payment_method,
    de.payment_method, de.paid_date, de.payment_reference,
    COALESCE(de.payment_status, 'pending'), de.payment_note, de.paid_at,
    NULLIF(btrim(COALESCE(up.first_name,'') || ' ' || COALESCE(up.last_name,'')), ''),
    v.id, COALESCE(NULLIF(btrim(v.display_name), ''), v.legal_name, v.name),
    de.facility_id,
    de.voided_at, de.voided_reason, de.reissued_from_entry_id,
    de.check_register_id, cr.check_number, cr.status,
    de.contractor_payment_id,
    ba.id, ba.account_name || COALESCE(' ••' || ba.last_four, ''),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'id',    ba2.id,
              'label', ba2.account_name || COALESCE(' ••' || ba2.last_four, ''))
            ORDER BY ba2.account_name), '[]'::jsonb)
       FROM bank_account ba2
      WHERE ba2.llc_id = COALESCE(de.llc_id, db.llc_id,
                                  public.payout_paying_llc(de.staff_id, de.facility_id))
        AND ba2.active),
    CASE WHEN an.rn = 1
         THEN public.payout_adjustment_lines(de.batch_id, de.staff_id, de.llc_id)
         ELSE '[]'::jsonb END
  FROM disbursement_entry de
  JOIN disbursement_batch db ON db.id = de.batch_id
  JOIN anchor an            ON an.id = de.id
  LEFT JOIN staff s         ON s.id = de.staff_id
  LEFT JOIN facility f      ON f.id = de.facility_id
  LEFT JOIN llc l           ON l.llc_id = de.llc_id
  LEFT JOIN user_profile up ON up.id = de.paid_by
  LEFT JOIN check_register cr ON cr.id = de.check_register_id
  LEFT JOIN LATERAL (
    SELECT vv.* FROM vendor vv
     WHERE vv.staff_id = de.staff_id
     ORDER BY (COALESCE(vv.is_active, vv.active, true)) DESC, vv.created_at
     LIMIT 1) v ON true
  LEFT JOIN bank_account ba
         ON ba.id = public.payout_default_bank_account(
              COALESCE(de.llc_id, db.llc_id,
                       public.payout_paying_llc(de.staff_id, de.facility_id)))
  WHERE de.batch_id = p_batch_id
  ORDER BY 3;
END;
$function$;

COMMENT ON FUNCTION public.get_payout_run_entries(uuid) IS
  'One row per worker on a payout run: what they earned, how they were paid, '
  'and — appended — adjustment_lines, the individual adjustments folded into '
  'that line with their service_dates. The lines hang on the anchor entry for '
  'each (worker, company), the same entry generate_disbursement_batch wrote the '
  'total onto, so a ride is never printed against two homes.';

GRANT EXECUTE ON FUNCTION public.get_payout_run_entries(uuid) TO authenticated, service_role;


-- ---------------------------------------------------------------------------
-- 3. get_staff_payout_entries — the Contractor Payment Statement
-- ---------------------------------------------------------------------------
-- The statement is the document a contractor is shown. It is a Contractor
-- Payment Statement, never a pay stub, and it names the company rather than its
-- code — both already true, and both preserved here. What it could not do was
-- say what an adjustment was for.
DROP FUNCTION IF EXISTS public.get_staff_payout_entries(uuid);

CREATE FUNCTION public.get_staff_payout_entries(p_staff_id uuid)
RETURNS TABLE (
  entry_id           uuid,
  batch_id           uuid,
  batch_status       text,
  period_start       date,
  period_end         date,
  llc_id             text,
  llc_name           text,
  facility_name      text,
  days_worked        numeric,
  rate               numeric,
  gross_disbursement numeric,
  adjustments_total  numeric,
  net_disbursement   numeric,
  payment_method     text,
  paid_date          date,
  payment_reference  text,
  payment_status     text,
  vendor_id          uuid,
  vendor_name        text,
  -- APPENDED, same rule and same anchor as the payout run above.
  adjustment_lines   jsonb
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  with anchor as (
    select e2.id,
           row_number() over (
             partition by e2.batch_id, e2.staff_id, e2.llc_id
             order by (coalesce(e2.adjustments_total, 0) <> 0) desc,
                      e2.gross_disbursement desc nulls last,
                      e2.created_at) as rn
      from disbursement_entry e2
     where e2.staff_id = p_staff_id
  )
  select e.id, b.id, b.status, b.period_start, b.period_end,
         e.llc_id, coalesce(l.name, e.llc_id), f.name,
         e.days_worked, e.rate, e.gross_disbursement, e.adjustments_total, e.net_disbursement,
         e.payment_method, e.paid_date, e.payment_reference,
         coalesce(e.payment_status, 'pending'),
         v.id, v.name,
         case when an.rn = 1
              then public.payout_adjustment_lines(e.batch_id, e.staff_id, e.llc_id)
              else '[]'::jsonb end
  from disbursement_entry e
  join disbursement_batch b on b.id = e.batch_id
  join anchor an            on an.id = e.id
  left join llc l      on l.llc_id = e.llc_id
  left join facility f on f.id = e.facility_id
  left join vendor v   on v.staff_id = e.staff_id
  where e.staff_id = p_staff_id
  order by b.period_end desc, b.period_start desc, e.created_at desc;
$$;

COMMENT ON FUNCTION public.get_staff_payout_entries(uuid) IS
  'One worker''s payout-run lines, newest first — the Contractor Payment '
  'Statement. Read-only, one staff member, company BY NAME. adjustment_lines is '
  'appended: the individual adjustments behind each line''s total, with their '
  'service_dates, so the statement can say which day a deduction or a bonus was '
  'for instead of showing a bare signed figure.';

GRANT EXECUTE ON FUNCTION public.get_staff_payout_entries(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';


-- ---------------------------------------------------------------------------
-- 4. get_staff_payment_history — the staff file's Payout History
-- ---------------------------------------------------------------------------
-- This one reads the contractor payment LEDGER, not disbursement entries, so
-- applied_batch_id is the wrong key: a payment recorded through
-- record_contractor_payment never belongs to a batch. It records exactly which
-- adjustments it applied in contractor_payment.applied_adjustment_ids — the
-- array a void reads to hand them back — and that array is the link here.
--
-- Two different keys because there are genuinely two payment paths, and each
-- one records what it consumed in its own place. Nothing is inferred from
-- (worker, company, period): re-deriving that set is exactly what
-- 20260904120000 added the id array to stop, because a period split across two
-- checks resolves to the wrong rows.
CREATE OR REPLACE FUNCTION public.payout_adjustment_lines_by_ids(p_ids uuid[])
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id',              a.id,
           'description',     a.description,
           'amount',          a.amount,
           'adjustment_type', a.adjustment_type,
           'service_date',    a.service_date,
           'period_start',    a.period_start,
           'period_end',      a.period_end,
           'days_count',      a.days_count)
         ORDER BY a.service_date NULLS LAST, a.created_at), '[]'::jsonb)
    FROM staff_payroll_adjustment a
   WHERE a.id = ANY(COALESCE(p_ids, '{}'::uuid[]));
$$;

COMMENT ON FUNCTION public.payout_adjustment_lines_by_ids(uuid[]) IS
  'The adjustments named by an id array — contractor_payment.applied_adjustment_'
  'ids — each with its service_date. The ledger''s counterpart to '
  'payout_adjustment_lines(), which keys on applied_batch_id instead.';

GRANT EXECUTE ON FUNCTION public.payout_adjustment_lines_by_ids(uuid[]) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_staff_payment_history(uuid);

CREATE FUNCTION public.get_staff_payment_history(p_staff_id uuid)
RETURNS TABLE (
  id uuid, pay_date date, period_start date, period_end date,
  llc_name text, facility_name text, method text, reference text,
  days numeric, rate numeric, gross numeric, adjustments_total numeric,
  loan_deduction numeric, net_amount numeric, payment_type text,
  taxable_1099 boolean, status text, source text, notes text,
  -- APPENDED. The adjustments this payment applied, with their service_dates.
  adjustment_lines jsonb
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT cp.id, cp.pay_date, cp.period_start, cp.period_end,
         COALESCE(l.name, cp.llc_id), f.name, cp.method, cp.reference,
         cp.days, cp.rate, cp.gross, cp.adjustments_total, cp.loan_deduction,
         cp.net_amount, cp.payment_type, cp.taxable_1099, cp.status, cp.source, cp.notes,
         public.payout_adjustment_lines_by_ids(cp.applied_adjustment_ids)
  FROM contractor_payment cp
  LEFT JOIN llc l ON l.llc_id = cp.llc_id
  LEFT JOIN facility f ON f.id = cp.facility_id
  WHERE cp.staff_id = p_staff_id AND cp.status <> 'voided'
  ORDER BY cp.pay_date DESC, cp.created_at DESC;
$$;

COMMENT ON FUNCTION public.get_staff_payment_history(uuid) IS
  'One worker''s contractor payment ledger, newest first, voided rows excluded. '
  'SECURITY DEFINER so the payroll-gated staff profile can read a history the '
  'finance-only RLS policy would otherwise hide; scoped to one staff member and '
  'exposing no other payee. adjustment_lines is appended: the adjustments the '
  'payment applied, named by contractor_payment.applied_adjustment_ids, each '
  'with its service_date.';

GRANT EXECUTE ON FUNCTION public.get_staff_payment_history(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
