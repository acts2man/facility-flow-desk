CREATE OR REPLACE FUNCTION public.set_ssn_pin(p_current_pin text DEFAULT NULL::text, p_new_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare r user_profile%rowtype;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','You do not have permission to set an SSN PIN'); end if;
  if p_new_pin is null or p_new_pin !~ '^\d{4}$' then return jsonb_build_object('error','PIN must be exactly 4 digits'); end if;
  select * into r from user_profile where id = auth.uid();
  if r.ssn_pin_hash is not null then
    if p_current_pin is null or crypt(p_current_pin, r.ssn_pin_hash) <> r.ssn_pin_hash then
      return jsonb_build_object('error','Current PIN is incorrect');
    end if;
  end if;
  update user_profile set
    ssn_pin_hash = crypt(p_new_pin, gen_salt('bf')),
    ssn_pin_attempts = 0, ssn_pin_locked_until = null, updated_at = now()
    where id = auth.uid();
  return jsonb_build_object('success', true);
end; $function$
