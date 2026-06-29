CREATE OR REPLACE FUNCTION public.update_user_profile_picture(p_user_id uuid, p_profile_picture_url text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
begin
  update user_profile
    set profile_photo_url = p_profile_picture_url, updated_at = now()
    where id = p_user_id;
  if not found then return jsonb_build_object('error','user_not_found'); end if;
  return jsonb_build_object('success', true);
end; $function$
