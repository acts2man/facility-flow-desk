CREATE OR REPLACE FUNCTION public._can_access_ssn()
 RETURNS boolean
 LANGUAGE sql
AS $function$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and (up.role = 'admin' or normalize_role(fa.assigned_role) in
        ('executive_director','office_manager','accounting_manager',
         'resident_services_coordinator','app_manager','it_department'))
  );
$function$
