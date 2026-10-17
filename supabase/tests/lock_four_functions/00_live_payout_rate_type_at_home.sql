CREATE OR REPLACE FUNCTION public.payout_rate_type_at_home()
 RETURNS TABLE(staff_id uuid, facility_id uuid, pay_rate_type text, rate_type_source text)
 LANGUAGE sql
 STABLE
AS $function$
WITH role_type AS (
  SELECT sra.staff_id, sra.facility_id,
         (array_agg(sra.pay_rate_type
                    ORDER BY sra.pay_rate DESC NULLS LAST, sra.id))[1] AS pay_rate_type
    FROM public.staff_role_assignment sra
   WHERE sra.status = 'active'
     AND sra.staff_id IS NOT NULL
     AND sra.facility_id IS NOT NULL
   GROUP BY sra.staff_id, sra.facility_id
)
SELECT st.id AS staff_id,
       f.id  AS facility_id,
       COALESCE(rt.pay_rate_type, st.pay_rate_type) AS pay_rate_type,
       CASE WHEN rt.pay_rate_type IS NOT NULL THEN 'role_assignment'
            WHEN st.pay_rate_type IS NOT NULL THEN 'staff'
            END AS rate_type_source
  FROM public.staff st
  CROSS JOIN public.facility f
  LEFT JOIN role_type rt ON rt.staff_id = st.id AND rt.facility_id = f.id;
$function$;
