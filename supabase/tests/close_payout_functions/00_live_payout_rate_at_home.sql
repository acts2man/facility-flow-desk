-- payout_rate_at_home VERBATIM from production (pg_get_functiondef, read
-- 2026-10-12, md5 311563df396cd261904692e24315821b). Loaded and md5-checked by
-- scripts/verify-close-payout-functions-sql.sh. Do not edit.
CREATE OR REPLACE FUNCTION public.payout_rate_at_home()
 RETURNS TABLE(staff_id uuid, facility_id uuid, pay_rate numeric, rate_source text)
 LANGUAGE sql
 STABLE
AS $function$
WITH role_rate AS (
  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate
    FROM public.staff_role_assignment sra
   WHERE sra.status = 'active'
     AND sra.staff_id IS NOT NULL
     AND sra.facility_id IS NOT NULL
   GROUP BY sra.staff_id, sra.facility_id
)
SELECT st.id AS staff_id,
       f.id  AS facility_id,
       COALESCE(rr.pay_rate, st.pay_rate) AS pay_rate,
       CASE WHEN rr.pay_rate IS NOT NULL THEN 'role_assignment'
            WHEN st.pay_rate IS NOT NULL THEN 'staff'
            END AS rate_source
  FROM public.staff st
  CROSS JOIN public.facility f
  LEFT JOIN role_rate rr ON rr.staff_id = st.id AND rr.facility_id = f.id;
$function$;
