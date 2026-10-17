-- payout_adjustment_lines and payout_adjustment_lines_by_ids VERBATIM from
-- production (pg_get_functiondef, read 2026-10-12; md5
-- cd75e5b62147f0f2219c799b0f91e094 and b4abd26bcc8e96b1e4e07ef7bb30a465).
-- Loaded and md5-checked by scripts/verify-close-payout-functions-sql.sh.
-- Do not edit.
CREATE OR REPLACE FUNCTION public.payout_adjustment_lines(p_batch_id uuid, p_staff_id uuid, p_llc_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.payout_adjustment_lines_by_ids(p_ids uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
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
$function$;
