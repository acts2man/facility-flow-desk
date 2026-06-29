CREATE OR REPLACE FUNCTION public.reveal_ssn(p_pin text, p_encrypted text DEFAULT NULL::text, p_resident_id uuid DEFAULT NULL::uuid, p_policy_id uuid DEFAULT NULL::uuid, p_staff_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_attempts int; v_key text; v_ssn text;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  select * into r from user_profile where id = auth.uid();
  if r.ssn_pin_hash is null then return jsonb_build_object('error','PIN_NOT_SET'); end if;
  if r.ssn_pin_locked_until is not null and r.ssn_pin_locked_until > now() then
    return jsonb_build_object('error','LOCKED'); end if;

  if crypt(p_pin, r.ssn_pin_hash) = r.ssn_pin_hash then
    update user_profile set ssn_pin_attempts = 0, ssn_pin_locked_until = null where id = auth.uid();
    if p_encrypted is null or length(p_encrypted) = 0 then
      return jsonb_build_object('error','no_ssn_on_file'); end if;
    select decrypted_secret into v_key from vault.decrypted_secrets where name = 'ssn_enc_key';
    begin
      v_ssn := pgp_sym_decrypt(decode(p_encrypted,'base64'), v_key);
    exception when others then
      insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,success)
        values (auth.uid(), r.email, 'reveal', p_resident_id, p_policy_id, false);
      return jsonb_build_object('error','decrypt_failed');
    end;
    insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,success)
      values (auth.uid(), r.email, 'reveal', p_resident_id, p_policy_id, true);
    return jsonb_build_object('ssn', v_ssn);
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
