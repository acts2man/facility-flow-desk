CREATE OR REPLACE FUNCTION public.update_user_name(p_user_id uuid, p_first_name text, p_last_name text, p_full_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
begin
  update user_profile
    set first_name = p_first_name, last_name = p_last_name, updated_at = now()
    where id = p_user_id;
  if not found then return jsonb_build_object('error','user_not_found'); end if;
  return jsonb_build_object('success', true);
end; $function$
