CREATE OR REPLACE FUNCTION public.get_ssn_pin_status()
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare r user_profile%rowtype;
begin
  select * into r from user_profile where id = auth.uid();
  return jsonb_build_object(
    'can_access', _can_access_ssn(),
    'has_pin', r.ssn_pin_hash is not null,
    'locked', (r.ssn_pin_locked_until is not null and r.ssn_pin_locked_until > now()),
    'locked_until', r.ssn_pin_locked_until);
end; $function$
