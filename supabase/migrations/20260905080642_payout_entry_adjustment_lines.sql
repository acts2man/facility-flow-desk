-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.payout_adjustment_lines(
  p_batch_id uuid,
  p_staff_id uuid,
  p_llc_id   text
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $pal$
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
$pal$;

COMMENT ON FUNCTION public.payout_adjustment_lines(uuid, uuid, text) IS
  'The individual staff_payroll_adjustment rows one payout run applied for one (worker, paying company), each with its service_date. Keyed on applied_batch_id, so a line belongs to the run that consumed it and to no other.';

GRANT EXECUTE ON FUNCTION public.payout_adjustment_lines(uuid, uuid, text) TO authenticated, service_role;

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
  adjustment_lines       jsonb
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to view the payout run';
  END IF;

  RETURN QUERY
  WITH anchor AS (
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
    ba.id, ba.account_name || COALESCE(' ..' || ba.last_four, ''),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'id',    ba2.id,
              'label', ba2.account_name || COALESCE(' ..' || ba2.last_four, ''))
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
  'One row per worker on a payout run: what they earned, how they were paid, and - appended - adjustment_lines, the individual adjustments folded into that line with their service_dates. The lines hang on the anchor entry for each (worker, company) so a ride is never printed against two homes.';

GRANT EXECUTE ON FUNCTION public.get_payout_run_entries(uuid) TO authenticated, service_role;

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
  adjustment_lines   jsonb
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $spe$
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
$spe$;

COMMENT ON FUNCTION public.get_staff_payout_entries(uuid) IS
  'One worker payout-run lines, newest first - the Contractor Payment Statement. Read-only, one staff member, company BY NAME. adjustment_lines is appended: the individual adjustments behind each line total, with their service_dates.';

GRANT EXECUTE ON FUNCTION public.get_staff_payout_entries(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.payout_adjustment_lines_by_ids(p_ids uuid[])
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $pbi$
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
$pbi$;

COMMENT ON FUNCTION public.payout_adjustment_lines_by_ids(uuid[]) IS
  'The adjustments named by an id array - contractor_payment.applied_adjustment_ids - each with its service_date. The ledger counterpart to payout_adjustment_lines(), which keys on applied_batch_id instead.';

GRANT EXECUTE ON FUNCTION public.payout_adjustment_lines_by_ids(uuid[]) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_staff_payment_history(uuid);

CREATE FUNCTION public.get_staff_payment_history(p_staff_id uuid)
RETURNS TABLE (
  id uuid, pay_date date, period_start date, period_end date,
  llc_name text, facility_name text, method text, reference text,
  days numeric, rate numeric, gross numeric, adjustments_total numeric,
  loan_deduction numeric, net_amount numeric, payment_type text,
  taxable_1099 boolean, status text, source text, notes text,
  adjustment_lines jsonb
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $sph$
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
$sph$;

COMMENT ON FUNCTION public.get_staff_payment_history(uuid) IS
  'One worker contractor payment ledger, newest first, voided rows excluded. SECURITY DEFINER so the payroll-gated staff profile can read a history the finance-only RLS policy would otherwise hide; scoped to one staff member. adjustment_lines is appended: the adjustments the payment applied, named by contractor_payment.applied_adjustment_ids.';

GRANT EXECUTE ON FUNCTION public.get_staff_payment_history(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
