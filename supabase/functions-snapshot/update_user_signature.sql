CREATE OR REPLACE FUNCTION public.update_user_signature(p_html text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  update user_profile set email_signature = p_html where id = auth.uid();
end;
$function$
