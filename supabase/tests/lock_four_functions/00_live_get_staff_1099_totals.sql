CREATE OR REPLACE FUNCTION public.get_staff_1099_totals(p_staff_id uuid)
 RETURNS TABLE(tax_year integer, llc_id text, llc_name text, total numeric, payment_count bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT date_part('year', cp.pay_date)::int, cp.llc_id, COALESCE(l.name, cp.llc_id),
         SUM(cp.net_amount), COUNT(*)
  FROM contractor_payment cp
  LEFT JOIN llc l ON l.llc_id = cp.llc_id
  WHERE cp.staff_id = p_staff_id AND cp.status <> 'voided' AND cp.taxable_1099 = true
  GROUP BY 1,2,3 ORDER BY 1 DESC, 4 DESC;
$function$;
