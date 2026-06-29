CREATE OR REPLACE FUNCTION public.list_all_users()
 RETURNS jsonb
 LANGUAGE sql
AS $function$
  select jsonb_build_object('users', coalesce(jsonb_agg(u order by u->>'email'), '[]'::jsonb))
  from (
    select jsonb_build_object(
      'id', id, 'email', email,
      'first_name', first_name, 'last_name', last_name,
      'full_name', nullif(trim(coalesce(first_name,'') || ' ' || coalesce(last_name,'')), ''),
      'display_name', display_name,
      'role', role, 'is_admin', coalesce(is_admin,false), 'is_active', coalesce(is_active,true),
      'profile_picture_url', profile_photo_url,
      'created_date', created_at,
      'department', department, 'departments', coalesce(departments,'[]'::jsonb),
      'inbox_email', inbox_email, 'tab_access', coalesce(tab_access,'[]'::jsonb),
      'approval_status', approval_status, 'approved_by', approved_by,
      'approved_at', approved_at, 'denial_reason', denial_reason
    ) as u
    from user_profile
  ) rows;
$function$
