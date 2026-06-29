CREATE OR REPLACE FUNCTION public.note_assignable_users()
 RETURNS jsonb
 LANGUAGE sql
AS $function$
  select jsonb_build_object('users', coalesce(jsonb_agg(
    jsonb_build_object('id', id, 'full_name',
      nullif(trim(coalesce(first_name,'') || ' ' || coalesce(last_name,'')), ''),
      'email', email, 'functional_role', role)
  ), '[]'::jsonb))
  from user_profile
  where coalesce(is_active, true) = true;
$function$
