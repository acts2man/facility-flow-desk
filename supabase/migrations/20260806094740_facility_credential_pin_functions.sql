-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- PIN-gated save/reveal for facility portal passwords.
-- Reuses the existing SSN PIN (user_profile.ssn_pin_hash) and vault key 'ssn_enc_key'
-- so staff manage one PIN, not two.

create or replace function public.save_facility_credential(
  p_pin text,
  p_target text,          -- 'utility' | 'license'
  p_record_id uuid,
  p_password text
) returns jsonb
language plpgsql
security definer
set search_path to 'public','extensions'
as $function$
declare r user_profile%rowtype; v_attempts int; v_key text; v_enc text; v_fac uuid;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  if p_target not in ('utility','license') then return jsonb_build_object('error','bad_target'); end if;

  select * into r from user_profile where id = auth.uid();
  if r.ssn_pin_hash is null then return jsonb_build_object('error','PIN_NOT_SET'); end if;
  if r.ssn_pin_locked_until is not null and r.ssn_pin_locked_until > now() then
    return jsonb_build_object('error','LOCKED'); end if;

  if crypt(p_pin, r.ssn_pin_hash) <> r.ssn_pin_hash then
    update user_profile set ssn_pin_attempts = coalesce(ssn_pin_attempts,0)+1 where id = auth.uid()
      returning ssn_pin_attempts into v_attempts;
    insert into credential_access_log (user_id,user_email,action,target_table,record_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_target, p_record_id, false);
    if v_attempts >= 3 then
      update user_profile set ssn_pin_locked_until = now()+interval '15 minutes', ssn_pin_attempts = 0
        where id = auth.uid();
      return jsonb_build_object('error','LOCKED');
    end if;
    return jsonb_build_object('error','INVALID_PIN','attempts_remaining', 3 - v_attempts);
  end if;

  update user_profile set ssn_pin_attempts = 0, ssn_pin_locked_until = null where id = auth.uid();

  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'ssn_enc_key';
  if v_key is null then return jsonb_build_object('error','no_encryption_key'); end if;

  v_enc := encode(pgp_sym_encrypt(p_password, v_key), 'base64');

  if p_target = 'utility' then
    update facility_utility_account
      set password_encrypted = v_enc,
          password_last4 = right(p_password, 4),
          password_updated_at = now()
      where id = p_record_id
      returning facility_id into v_fac;
  else
    update facility_license
      set password_encrypted = v_enc,
          password_last4 = right(p_password, 4),
          password_updated_at = now()
      where id = p_record_id
      returning facility_id into v_fac;
  end if;

  if v_fac is null then return jsonb_build_object('error','record_not_found'); end if;

  insert into credential_access_log (user_id,user_email,action,target_table,record_id,facility_id,success)
    values (auth.uid(), r.email, 'save', p_target, p_record_id, v_fac, true);
  return jsonb_build_object('ok', true);
end; $function$;


create or replace function public.reveal_facility_credential(
  p_pin text,
  p_target text,
  p_record_id uuid
) returns jsonb
language plpgsql
security definer
set search_path to 'public','extensions'
as $function$
declare r user_profile%rowtype; v_attempts int; v_key text; v_enc text; v_fac uuid; v_pw text;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  if p_target not in ('utility','license') then return jsonb_build_object('error','bad_target'); end if;

  select * into r from user_profile where id = auth.uid();
  if r.ssn_pin_hash is null then return jsonb_build_object('error','PIN_NOT_SET'); end if;
  if r.ssn_pin_locked_until is not null and r.ssn_pin_locked_until > now() then
    return jsonb_build_object('error','LOCKED'); end if;

  if crypt(p_pin, r.ssn_pin_hash) <> r.ssn_pin_hash then
    update user_profile set ssn_pin_attempts = coalesce(ssn_pin_attempts,0)+1 where id = auth.uid()
      returning ssn_pin_attempts into v_attempts;
    insert into credential_access_log (user_id,user_email,action,target_table,record_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_target, p_record_id, false);
    if v_attempts >= 3 then
      update user_profile set ssn_pin_locked_until = now()+interval '15 minutes', ssn_pin_attempts = 0
        where id = auth.uid();
      return jsonb_build_object('error','LOCKED');
    end if;
    return jsonb_build_object('error','INVALID_PIN','attempts_remaining', 3 - v_attempts);
  end if;

  update user_profile set ssn_pin_attempts = 0, ssn_pin_locked_until = null where id = auth.uid();

  if p_target = 'utility' then
    select password_encrypted, facility_id into v_enc, v_fac
      from facility_utility_account where id = p_record_id;
  else
    select password_encrypted, facility_id into v_enc, v_fac
      from facility_license where id = p_record_id;
  end if;

  if v_enc is null or length(v_enc) = 0 then
    insert into credential_access_log (user_id,user_email,action,target_table,record_id,facility_id,success)
      values (auth.uid(), r.email, 'reveal', p_target, p_record_id, v_fac, false);
    return jsonb_build_object('error','no_password_on_file');
  end if;

  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'ssn_enc_key';
  begin
    v_pw := pgp_sym_decrypt(decode(v_enc,'base64'), v_key);
  exception when others then
    insert into credential_access_log (user_id,user_email,action,target_table,record_id,facility_id,success)
      values (auth.uid(), r.email, 'reveal', p_target, p_record_id, v_fac, false);
    return jsonb_build_object('error','decrypt_failed');
  end;

  insert into credential_access_log (user_id,user_email,action,target_table,record_id,facility_id,success)
    values (auth.uid(), r.email, 'reveal', p_target, p_record_id, v_fac, true);
  return jsonb_build_object('password', v_pw);
end; $function$;

revoke all on function public.save_facility_credential(text,text,uuid,text) from public, anon;
revoke all on function public.reveal_facility_credential(text,text,uuid) from public, anon;
grant execute on function public.save_facility_credential(text,text,uuid,text) to authenticated;
grant execute on function public.reveal_facility_credential(text,text,uuid) to authenticated;

notify pgrst, 'reload schema';
