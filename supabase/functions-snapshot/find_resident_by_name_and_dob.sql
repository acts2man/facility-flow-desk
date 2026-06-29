CREATE OR REPLACE FUNCTION public.find_resident_by_name_and_dob(p_first_name text, p_last_name text, p_date_of_birth text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_residents jsonb;
begin
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id',            res.id,
               'first_name',    res.first_name,
               'last_name',     res.last_name,
               'date_of_birth', res.date_of_birth
             )
             order by res.created_at desc
           ),
           '[]'::jsonb
         )
    into v_residents
  from public.resident res
  where lower(trim(res.first_name)) = lower(trim(coalesce(p_first_name,'')))
    and lower(trim(res.last_name))  = lower(trim(coalesce(p_last_name,'')))
    and (
      nullif(p_date_of_birth,'') is null
      or res.date_of_birth = p_date_of_birth::date
    );

  return jsonb_build_object('residents', v_residents);
end;
$function$
