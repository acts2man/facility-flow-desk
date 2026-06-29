CREATE OR REPLACE FUNCTION public.edit_ssn(p_pin text, p_new_ssn text DEFAULT NULL::text, p_resident_id uuid DEFAULT NULL::uuid, p_policy_id uuid DEFAULT NULL::uuid, p_staff_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_attempts int; v_key text; v_clean text; v_enc text;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  select * into r from user_profile where id = auth.uid();
  if r.ssn_pin_hash is null then return jsonb_build_object('error','PIN_NOT_SET'); end if;
  if r.ssn_pin_locked_until is not null and r.ssn_pin_locked_until > now() then
    return jsonb_build_object('error','LOCKED'); end if;

  if crypt(p_pin, r.ssn_pin_hash) = r.ssn_pin_hash then
    update user_profile set ssn_pin_attempts = 0, ssn_pin_locked_until = null where id = auth.uid();
    v_clean := regexp_replace(coalesce(p_new_ssn,''), '\D', '', 'g');
    if v_clean !~ '^\d{9}$' then
      return jsonb_build_object('error','SSN must be exactly 9 digits'); end if;
    select decrypted_secret into v_key from vault.decrypted_secrets where name = 'ssn_enc_key';
    v_enc := encode(pgp_sym_encrypt(v_clean, v_key), 'base64');
    insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,success)
      values (auth.uid(), r.email, 'edit', p_resident_id, p_policy_id, true);
    return jsonb_build_object('encrypted', v_enc, 'last4', right(v_clean,4));
  end if;

  update user_profile set ssn_pin_attempts = coalesce(ssn_pin_attempts,0)+1 where id = auth.uid()
    returning ssn_pin_attempts into v_attempts;
  insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,success)
    values (auth.uid(), r.email, 'pin_failed', p_resident_id, p_policy_id, false);
  if v_attempts >= 3 then
    update user_profile set ssn_pin_locked_until = now()+interval '15 minutes', ssn_pin_attempts = 0
      where id = auth.uid();
    return jsonb_build_object('error','LOCKED');
  end if;
  return jsonb_build_object('error','INVALID_PIN','attempts_remaining', 3 - v_attempts);
end; $function$
