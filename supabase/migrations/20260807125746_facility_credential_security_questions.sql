-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table public.facility_utility_account
  add column if not exists security_qa_encrypted text,
  add column if not exists security_qa_updated_at timestamptz;

alter table public.facility_license
  add column if not exists security_qa_encrypted text,
  add column if not exists security_qa_updated_at timestamptz;


create or replace function public.save_facility_credential(
  p_pin text,
  p_target text,          -- 'utility' | 'license'
  p_record_id uuid,
  p_password text,
  p_field text default 'password'   -- 'password' | 'security_qa'
) returns jsonb
language plpgsql
security definer
set search_path to 'public','extensions'
as $function$
declare r user_profile%rowtype; v_attempts int; v_key text; v_enc text; v_fac uuid;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  if p_target not in ('utility','license') then return jsonb_build_object('error','bad_target'); end if;
  if p_field not in ('password','security_qa') then return jsonb_build_object('error','bad_field'); end if;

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

  if p_target = 'utility' and p_field = 'password' then
    update facility_utility_account set password_encrypted = v_enc,
      password_last4 = right(p_password,4), password_updated_at = now()
      where id = p_record_id returning facility_id into v_fac;
  elsif p_target = 'utility' then
    update facility_utility_account set security_qa_encrypted = v_enc,
      security_qa_updated_at = now()
      where id = p_record_id returning facility_id into v_fac;
  elsif p_field = 'password' then
    update facility_license set password_encrypted = v_enc,
      password_last4 = right(p_password,4), password_updated_at = now()
      where id = p_record_id returning facility_id into v_fac;
  else
    update facility_license set security_qa_encrypted = v_enc,
      security_qa_updated_at = now()
      where id = p_record_id returning facility_id into v_fac;
  end if;

  if v_fac is null then return jsonb_build_object('error','record_not_found'); end if;

  insert into credential_access_log (user_id,user_email,action,target_table,record_id,facility_id,success)
    values (auth.uid(), r.email, 'save_'||p_field, p_target, p_record_id, v_fac, true);
  return jsonb_build_object('ok', true);
end; $function$;


create or replace function public.reveal_facility_credential(
  p_pin text,
  p_target text,
  p_record_id uuid,
  p_field text default 'password'
) returns jsonb
language plpgsql
security definer
set search_path to 'public','extensions'
as $function$
declare r user_profile%rowtype; v_attempts int; v_key text; v_enc text; v_fac uuid; v_val text;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  if p_target not in ('utility','license') then return jsonb_build_object('error','bad_target'); end if;
  if p_field not in ('password','security_qa') then return jsonb_build_object('error','bad_field'); end if;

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

  if p_target = 'utility' and p_field = 'password' then
    select password_encrypted, facility_id into v_enc, v_fac from facility_utility_account where id = p_record_id;
  elsif p_target = 'utility' then
    select security_qa_encrypted, facility_id into v_enc, v_fac from facility_utility_account where id = p_record_id;
  elsif p_field = 'password' then
    select password_encrypted, facility_id into v_enc, v_fac from facility_license where id = p_record_id;
  else
    select security_qa_encrypted, facility_id into v_enc, v_fac from facility_license where id = p_record_id;
  end if;

  if v_enc is null or length(v_enc) = 0 then
    insert into credential_access_log (user_id,user_email,action,target_table,record_id,facility_id,success)
      values (auth.uid(), r.email, 'reveal_'||p_field, p_target, p_record_id, v_fac, false);
    return jsonb_build_object('error','no_value_on_file');
  end if;

  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'ssn_enc_key';
  begin
    v_val := pgp_sym_decrypt(decode(v_enc,'base64'), v_key);
  exception when others then
    insert into credential_access_log (user_id,user_email,action,target_table,record_id,facility_id,success)
      values (auth.uid(), r.email, 'reveal_'||p_field, p_target, p_record_id, v_fac, false);
    return jsonb_build_object('error','decrypt_failed');
  end;

  insert into credential_access_log (user_id,user_email,action,target_table,record_id,facility_id,success)
    values (auth.uid(), r.email, 'reveal_'||p_field, p_target, p_record_id, v_fac, true);

  if p_field = 'password' then
    return jsonb_build_object('password', v_val);
  else
    return jsonb_build_object('security_qa', v_val);
  end if;
end; $function$;

revoke all on function public.save_facility_credential(text,text,uuid,text,text) from public, anon;
revoke all on function public.reveal_facility_credential(text,text,uuid,text) from public, anon;
grant execute on function public.save_facility_credential(text,text,uuid,text,text) to authenticated;
grant execute on function public.reveal_facility_credential(text,text,uuid,text) to authenticated;

notify pgrst, 'reload schema';
