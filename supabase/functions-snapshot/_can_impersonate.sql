CREATE OR REPLACE FUNCTION public._can_impersonate()
 RETURNS boolean
 LANGUAGE sql
AS $function$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and (up.role = 'admin' or normalize_role(fa.assigned_role) in ('app_manager','executive_director'))
  );
$function$
