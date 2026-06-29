CREATE OR REPLACE FUNCTION public.list_impersonation_candidates()
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
begin
  if not _can_impersonate() then return jsonb_build_object('error','not_authorized'); end if;
  return jsonb_build_object('users', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', up.id, 'email', up.email,
      'first_name', up.first_name, 'last_name', up.last_name,
      'full_name', nullif(trim(coalesce(up.first_name,'')||' '||coalesce(up.last_name,'')),''),
      'department', up.department,
      'functional_role', normalize_role(fa.assigned_role)
    ) order by up.email)
    from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id <> auth.uid()
  ), '[]'::jsonb));
end; $function$
