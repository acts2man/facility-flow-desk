CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  insert into public.user_profile (id, email, role, approval_status, is_active)
  values (new.id, new.email, 'staff', 'approved', true)
  on conflict (id) do nothing;
  return new;
end; $function$
