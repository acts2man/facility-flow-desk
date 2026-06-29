CREATE OR REPLACE FUNCTION public.normalize_role(p text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case p
    when 'care_home_admin'    then 'home_admin'
    when 'care_home_director' then 'home_director'
    when 'care_home_staff'    then 'caregiver'
    else p end;
$function$
