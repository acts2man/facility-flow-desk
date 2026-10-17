-- get_staff_payout_entries VERBATIM from production (pg_get_functiondef, read
-- 2026-10-12, md5 b2b593e0c07c4f27ac1285964f156669). Loaded and md5-checked by
-- scripts/verify-close-payout-functions-sql.sh. Do not edit.
CREATE OR REPLACE FUNCTION public.get_staff_payout_entries(p_staff_id uuid)
 RETURNS TABLE(entry_id uuid, batch_id uuid, batch_status text, period_start date, period_end date, llc_id text, llc_name text, facility_name text, days_worked numeric, rate numeric, gross_disbursement numeric, adjustments_total numeric, net_disbursement numeric, payment_method text, paid_date date, payment_reference text, payment_status text, vendor_id uuid, vendor_name text, adjustment_lines jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
