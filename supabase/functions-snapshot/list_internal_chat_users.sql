CREATE OR REPLACE FUNCTION public.list_internal_chat_users()
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object('users', coalesce(jsonb_agg(u order by u->>'email'), '[]'::jsonb))
  from (
    select jsonb_build_object(
      'id', id, 'email', email,
      'first_name', first_name, 'last_name', last_name,
      'full_name', nullif(trim(coalesce(first_name,'') || ' ' || coalesce(last_name,'')), ''),
      'display_name', display_name,
      'profile_picture_url', profile_photo_url,
      'department', department,
      'inbox_email', inbox_email
    ) as u
    from user_profile
    where coalesce(is_active, true)
  ) rows;
$function$
