-- ROLLBACK REFERENCE — NOT A MIGRATION. Nothing runs this file automatically.
--
-- The live definitions of every function the one-PIN change (migration
-- 20261007021931_unified_six_digit_pin.sql) replaces or depends on, captured
-- from production (ntkmjjfjlipdqxkykrtw) with pg_get_functiondef() on
-- 2026-10-07 ~01:50 UTC, BEFORE that migration existed. Each body below is
-- byte-for-byte what live returned; the md5 on each header line is
-- md5(pg_get_functiondef(oid)) as read from live, and matches the body below
-- (four bodies carry Windows CR LF line endings exactly as stored in live).
--
-- 15 definitions, 13 names. _can_access_ssn is NOT changed by the migration;
-- it is here because every other function depends on it.
--
-- HOW TO ROLL BACK (only by a new migration file merged to main, per CLAUDE.md
-- §0A — never by pasting this into the SQL editor): copy the CREATE OR
-- REPLACE blocks you need into a new migration. CREATE OR REPLACE keeps each
-- function's existing grants, so the ACL comments are a record, not a step.
--
-- WHAT A ROLLBACK CANNOT UNDO
--   * The 5 users' old 4-digit PIN hashes are set to NULL by the migration and
--     are NOT saved here or anywhere else (a 4-digit bcrypt hash is trivially
--     crackable, so keeping a copy would defeat clearing it). After a
--     rollback those 5 people set a new 4-digit PIN in their profile.
--   * 6-digit PINs set after the change live only in sensitive_doc_pin; the old
--     functions below never read that table, so those PINs simply stop
--     mattering.
--   * Audit rows written after the change (sensitive_doc_access_log,
--     ssn_access_log, credential_access_log, audit_log) stay. That is intended.
--   * ACH / Credit Card files uploaded to the private bucket stay where they
--     are; rolling these functions back does not touch them.

-- ═══ public._can_access_ssn()
-- live md5: b6f6d434d419c5fa253b0c8a788d0af9
-- live grants: anon=EXECUTE,authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE,PUBLIC=EXECUTE

CREATE OR REPLACE FUNCTION public._can_access_ssn()
 RETURNS boolean
 LANGUAGE sql
AS $function$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and (up.role = 'admin' or normalize_role(fa.assigned_role) in
        ('executive_director','office_manager','accounting_manager',
         'resident_services_coordinator','app_manager','it_department'))
  );
$function$
;


-- ═══ public.admin_reset_ssn_pin(p_user_id uuid)
-- live md5: 9fdb3d19ca535ffedc8ad7dbc32f76bc
-- live grants: anon=EXECUTE,authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE

CREATE OR REPLACE FUNCTION public.admin_reset_ssn_pin(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a user_profile%rowtype;
  t user_profile%rowtype;
  v_had_pin boolean;
begin
  -- Same gate as Administrative Personnel: platform role 'admin' + active.
  if not is_exec() then
    return jsonb_build_object('error','not_authorized');
  end if;

  select * into a from user_profile where id = auth.uid();
  select * into t from user_profile where id = p_user_id;
  if t.id is null then
    return jsonb_build_object('error','user_not_found');
  end if;

  v_had_pin := t.ssn_pin_hash is not null;

  -- CLEAR the PIN rather than setting a known one. The admin never learns or
  -- chooses another user's PIN; the user sets a fresh one themselves, and
  -- set_ssn_pin skips its current-PIN check while the hash is null.
  update user_profile
     set ssn_pin_hash        = null,
         ssn_pin_attempts    = 0,
         ssn_pin_locked_until = null,
         updated_at          = now()
   where id = p_user_id;

  insert into ssn_access_log (user_id, user_email, action, success)
  values (p_user_id, t.email, 'pin_reset_by_admin', true);

  insert into audit_log (source, event_category, action, actor_id, actor_email, actor_name,
                         entity_type, entity_id, notes)
  values ('user','access','ssn_pin_reset', a.id, a.email,
          nullif(trim(coalesce(a.first_name,'') || ' ' || coalesce(a.last_name,'')),''),
          'user_profile', p_user_id::text,
          'SSN access PIN cleared for ' || t.email || '. User must set a new PIN before revealing an SSN.');

  return jsonb_build_object('success', true, 'email', t.email, 'had_pin', v_had_pin);
end;
$function$
;


-- ═══ public.edit_ssn(p_pin text, p_new_ssn text, p_resident_id uuid, p_policy_id uuid, p_staff_id uuid)
-- live md5: 7b0ace114d356acd0405f2b872a78b0d
-- live grants: anon=EXECUTE,authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE,PUBLIC=EXECUTE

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
    insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,staff_id,success)
      values (auth.uid(), r.email, 'edit', p_resident_id, p_policy_id, p_staff_id, true);
    return jsonb_build_object('encrypted', v_enc, 'last4', right(v_clean,4));
  end if;

  update user_profile set ssn_pin_attempts = coalesce(ssn_pin_attempts,0)+1 where id = auth.uid()
    returning ssn_pin_attempts into v_attempts;
  insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,staff_id,success)
    values (auth.uid(), r.email, 'pin_failed', p_resident_id, p_policy_id, p_staff_id, false);
  if v_attempts >= 3 then
    update user_profile set ssn_pin_locked_until = now()+interval '15 minutes', ssn_pin_attempts = 0
      where id = auth.uid();
    return jsonb_build_object('error','LOCKED');
  end if;
  return jsonb_build_object('error','INVALID_PIN','attempts_remaining', 3 - v_attempts);
end; $function$
;


-- ═══ public.get_ssn_pin_status()
-- live md5: f363a792dcd97db8d867210e4f183310
-- live grants: anon=EXECUTE,authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE,PUBLIC=EXECUTE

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
;


-- ═══ public.reveal_admin_secret(p_pin text, p_id uuid, p_field text)
-- live md5: d80a6534df0b5ce71dea4af09afb2ada
-- live grants: anon=EXECUTE,authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE

CREATE OR REPLACE FUNCTION public.reveal_admin_secret(p_pin text, p_id uuid, p_field text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_key text; v_enc text; v_val text; v_attempts int;
begin
  if not public.is_exec() then return jsonb_build_object('error','not_authorized'); end if;
  if p_field not in ('ssn','bank_account','bank_routing') then
    return jsonb_build_object('error','bad_field'); end if;

  select * into r from user_profile where id = auth.uid();
  if r.ssn_pin_hash is null then return jsonb_build_object('error','PIN_NOT_SET'); end if;
  if r.ssn_pin_locked_until is not null and r.ssn_pin_locked_until > now() then
    return jsonb_build_object('error','LOCKED'); end if;

  if crypt(p_pin, r.ssn_pin_hash) <> r.ssn_pin_hash then
    update user_profile set ssn_pin_attempts = coalesce(ssn_pin_attempts,0)+1 where id=auth.uid()
      returning ssn_pin_attempts into v_attempts;
    insert into ssn_access_log (user_id,user_email,action,admin_personnel_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_id, false);
    if v_attempts >= 3 then
      update user_profile set ssn_pin_locked_until = now()+interval '15 minutes', ssn_pin_attempts=0
        where id=auth.uid();
      return jsonb_build_object('error','LOCKED');
    end if;
    return jsonb_build_object('error','INVALID_PIN','attempts_remaining', 3 - v_attempts);
  end if;

  update user_profile set ssn_pin_attempts=0, ssn_pin_locked_until=null where id=auth.uid();

  select case p_field when 'ssn' then ssn_encrypted
                      when 'bank_account' then bank_account_encrypted
                      else bank_routing_encrypted end
    into v_enc from admin_personnel where id = p_id;

  if v_enc is null or length(v_enc)=0 then
    insert into ssn_access_log (user_id,user_email,action,admin_personnel_id,success)
      values (auth.uid(), r.email, 'reveal_'||p_field, p_id, false);
    return jsonb_build_object('error','nothing_on_file');
  end if;

  select decrypted_secret into v_key from vault.decrypted_secrets where name='ssn_enc_key';
  begin
    v_val := pgp_sym_decrypt(decode(v_enc,'base64'), v_key);
  exception when others then
    insert into ssn_access_log (user_id,user_email,action,admin_personnel_id,success)
      values (auth.uid(), r.email, 'reveal_'||p_field, p_id, false);
    return jsonb_build_object('error','decrypt_failed');
  end;

  insert into ssn_access_log (user_id,user_email,action,admin_personnel_id,success)
    values (auth.uid(), r.email, 'reveal_'||p_field, p_id, true);
  return jsonb_build_object('value', v_val);
end; $function$
;


-- ═══ public.reveal_facility_credential(p_pin text, p_target text, p_record_id uuid)
-- live md5: 20f69be58fe3ad524d2553c55e378caf
-- live grants: authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE

CREATE OR REPLACE FUNCTION public.reveal_facility_credential(p_pin text, p_target text, p_record_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
end; $function$
;


-- ═══ public.reveal_facility_credential(p_pin text, p_target text, p_record_id uuid, p_field text)
-- live md5: c83dd6f1657752d6f2704e038bc5dd29
-- live grants: authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE

CREATE OR REPLACE FUNCTION public.reveal_facility_credential(p_pin text, p_target text, p_record_id uuid, p_field text DEFAULT 'password'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
end; $function$
;


-- ═══ public.reveal_ssn(p_pin text, p_encrypted text, p_resident_id uuid, p_policy_id uuid, p_staff_id uuid)
-- live md5: 08ca9792b07f7ed37401766ec032a028
-- live grants: anon=EXECUTE,authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE,PUBLIC=EXECUTE

CREATE OR REPLACE FUNCTION public.reveal_ssn(p_pin text, p_encrypted text DEFAULT NULL::text, p_resident_id uuid DEFAULT NULL::uuid, p_policy_id uuid DEFAULT NULL::uuid, p_staff_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_attempts int; v_key text; v_ssn text;
        v_enc text; v_vendor_id uuid;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  select * into r from user_profile where id = auth.uid();
  if r.ssn_pin_hash is null then return jsonb_build_object('error','PIN_NOT_SET'); end if;
  if r.ssn_pin_locked_until is not null and r.ssn_pin_locked_until > now() then
    return jsonb_build_object('error','LOCKED'); end if;

  if crypt(p_pin, r.ssn_pin_hash) = r.ssn_pin_hash then
    update user_profile set ssn_pin_attempts = 0, ssn_pin_locked_until = null where id = auth.uid();

    v_enc := p_encrypted;
    if p_staff_id is not null and (v_enc is null or length(v_enc) = 0) then
      select v.tax_id_encrypted, v.id into v_enc, v_vendor_id
      from vendor v where v.staff_id = p_staff_id
      order by (v.tax_id_encrypted is not null) desc limit 1;
    end if;

    if v_enc is null or length(v_enc) = 0 then
      insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,staff_id,vendor_id,success)
        values (auth.uid(), r.email, 'reveal', p_resident_id, p_policy_id, p_staff_id, v_vendor_id, false);
      return jsonb_build_object('error','no_ssn_on_file');
    end if;

    -- Legacy Base44 AES-GCM format ("<24 hex>:<hex>"). The key that could read these
    -- (SSN_ENCRYPTION_KEY) no longer exists, so they can never be decrypted. Say so plainly
    -- instead of returning a generic failure.
    if v_enc ~ '^[0-9a-f]{24}:[0-9a-f]+$' then
      insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,staff_id,vendor_id,success)
        values (auth.uid(), r.email, 'reveal', p_resident_id, p_policy_id, p_staff_id, v_vendor_id, false);
      return jsonb_build_object('error','legacy_format_reenter_required',
        'message','This number was saved by the old system and can no longer be read. Please re-enter it to store it securely.');
    end if;

    select decrypted_secret into v_key from vault.decrypted_secrets where name = 'ssn_enc_key';
    begin
      v_ssn := pgp_sym_decrypt(decode(v_enc,'base64'), v_key);
    exception when others then
      insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,staff_id,vendor_id,success)
        values (auth.uid(), r.email, 'reveal', p_resident_id, p_policy_id, p_staff_id, v_vendor_id, false);
      return jsonb_build_object('error','decrypt_failed');
    end;

    insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,staff_id,vendor_id,success)
      values (auth.uid(), r.email, 'reveal', p_resident_id, p_policy_id, p_staff_id, v_vendor_id, true);
    return jsonb_build_object('ssn', v_ssn);
  end if;

  update user_profile set ssn_pin_attempts = coalesce(ssn_pin_attempts,0)+1 where id = auth.uid()
    returning ssn_pin_attempts into v_attempts;
  insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,staff_id,success)
    values (auth.uid(), r.email, 'pin_failed', p_resident_id, p_policy_id, p_staff_id, false);
  if v_attempts >= 3 then
    update user_profile set ssn_pin_locked_until = now()+interval '15 minutes', ssn_pin_attempts = 0
      where id = auth.uid();
    return jsonb_build_object('error','LOCKED');
  end if;
  return jsonb_build_object('error','INVALID_PIN','attempts_remaining', 3 - v_attempts);
end; $function$
;


-- ═══ public.save_admin_secret(p_pin text, p_id uuid, p_field text, p_value text)
-- live md5: a640f1f66ecd9c1dab18e3ace72e0dbb
-- live grants: anon=EXECUTE,authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE

CREATE OR REPLACE FUNCTION public.save_admin_secret(p_pin text, p_id uuid, p_field text, p_value text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_key text; v_enc text; v_last4 text; v_attempts int;
begin
  if not public.is_exec() then return jsonb_build_object('error','not_authorized'); end if;
  if p_field not in ('ssn','bank_account','bank_routing') then
    return jsonb_build_object('error','bad_field'); end if;

  select * into r from user_profile where id = auth.uid();
  if r.ssn_pin_hash is null then return jsonb_build_object('error','PIN_NOT_SET'); end if;
  if r.ssn_pin_locked_until is not null and r.ssn_pin_locked_until > now() then
    return jsonb_build_object('error','LOCKED'); end if;

  if crypt(p_pin, r.ssn_pin_hash) <> r.ssn_pin_hash then
    update user_profile set ssn_pin_attempts = coalesce(ssn_pin_attempts,0)+1 where id=auth.uid()
      returning ssn_pin_attempts into v_attempts;
    insert into ssn_access_log (user_id,user_email,action,admin_personnel_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_id, false);
    if v_attempts >= 3 then
      update user_profile set ssn_pin_locked_until = now()+interval '15 minutes', ssn_pin_attempts=0
        where id=auth.uid();
      return jsonb_build_object('error','LOCKED');
    end if;
    return jsonb_build_object('error','INVALID_PIN','attempts_remaining', 3 - v_attempts);
  end if;

  update user_profile set ssn_pin_attempts=0, ssn_pin_locked_until=null where id=auth.uid();

  select decrypted_secret into v_key from vault.decrypted_secrets where name='ssn_enc_key';
  v_enc  := encode(pgp_sym_encrypt(regexp_replace(p_value,'[^0-9]','','g'), v_key),'base64');
  v_last4 := right(regexp_replace(p_value,'[^0-9]','','g'), 4);

  if p_field='ssn' then
    update admin_personnel set ssn_encrypted=v_enc, ssn_last4=v_last4 where id=p_id;
  elsif p_field='bank_account' then
    update admin_personnel set bank_account_encrypted=v_enc, bank_account_last4=v_last4 where id=p_id;
  else
    update admin_personnel set bank_routing_encrypted=v_enc, bank_routing_last4=v_last4 where id=p_id;
  end if;

  insert into ssn_access_log (user_id,user_email,action,admin_personnel_id,success)
    values (auth.uid(), r.email, 'edit_'||p_field, p_id, true);
  return jsonb_build_object('ok', true, 'last4', v_last4);
end; $function$
;


-- ═══ public.save_facility_credential(p_pin text, p_target text, p_record_id uuid, p_password text)
-- live md5: 464b352a6a1629c5412b2f497393d54f
-- live grants: authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE

CREATE OR REPLACE FUNCTION public.save_facility_credential(p_pin text, p_target text, p_record_id uuid, p_password text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
end; $function$
;


-- ═══ public.save_facility_credential(p_pin text, p_target text, p_record_id uuid, p_password text, p_field text)
-- live md5: 633a46488f917308f18b530528c972df
-- live grants: authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE

CREATE OR REPLACE FUNCTION public.save_facility_credential(p_pin text, p_target text, p_record_id uuid, p_password text, p_field text DEFAULT 'password'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
end; $function$
;


-- ═══ public.save_staff_tax_id(p_pin text, p_staff_id uuid, p_new_tax_id text, p_tax_id_type text)
-- live md5: fc3fcb79ee43bc37aed599873493c0b6
-- live grants: anon=EXECUTE,authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE

CREATE OR REPLACE FUNCTION public.save_staff_tax_id(p_pin text, p_staff_id uuid, p_new_tax_id text, p_tax_id_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  r          user_profile%rowtype;
  v_attempts int;
  v_key      text;
  v_clean    text;
  v_enc      text;
  v_vendor   uuid;
  v_last4    text;
begin
  if not _can_access_ssn() then
    return jsonb_build_object('error','not_authorized');
  end if;

  select * into r from user_profile where id = auth.uid();
  if r.ssn_pin_hash is null then return jsonb_build_object('error','PIN_NOT_SET'); end if;
  if r.ssn_pin_locked_until is not null and r.ssn_pin_locked_until > now() then
    return jsonb_build_object('error','LOCKED');
  end if;

  -- Wrong PIN: count it, log it, lock at 3. Same ladder as reveal_ssn/edit_ssn.
  if crypt(p_pin, r.ssn_pin_hash) <> r.ssn_pin_hash then
    update user_profile set ssn_pin_attempts = coalesce(ssn_pin_attempts,0)+1
      where id = auth.uid() returning ssn_pin_attempts into v_attempts;
    insert into ssn_access_log (user_id,user_email,action,staff_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_staff_id, false);
    if v_attempts >= 3 then
      update user_profile set ssn_pin_locked_until = now()+interval '15 minutes',
                              ssn_pin_attempts = 0
        where id = auth.uid();
      return jsonb_build_object('error','LOCKED');
    end if;
    return jsonb_build_object('error','INVALID_PIN','attempts_remaining', 3 - v_attempts);
  end if;

  update user_profile set ssn_pin_attempts = 0, ssn_pin_locked_until = null
    where id = auth.uid();

  -- Tax id TYPE is required: a 9-digit number is meaningless on a 1099 without
  -- knowing whether it is an SSN, an ITIN or an EIN.
  if p_tax_id_type is null or p_tax_id_type not in ('ssn','itin','ein') then
    return jsonb_build_object('error','tax_id_type_required');
  end if;

  v_clean := regexp_replace(coalesce(p_new_tax_id,''), '\D', '', 'g');
  if v_clean !~ '^\d{9}$' then
    return jsonb_build_object('error','Tax ID must be exactly 9 digits');
  end if;

  -- The ENCRYPTED value has no column on staff — it lives on the linked vendor.
  -- No vendor means nowhere to put it, which must be an error and never a
  -- silent partial save.
  select v.id into v_vendor from vendor v where v.staff_id = p_staff_id limit 1;
  if v_vendor is null then
    return jsonb_build_object('error','no_linked_vendor');
  end if;

  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'ssn_enc_key';
  v_enc   := encode(pgp_sym_encrypt(v_clean, v_key), 'base64');
  v_last4 := right(v_clean, 4);

  update vendor
     set tax_id_encrypted = v_enc,
         tax_id_last4     = v_last4,
         tax_id_type      = p_tax_id_type,
         updated_at       = now()
   where id = v_vendor;

  update staff
     set tax_id_last4 = v_last4,
         tax_id_type  = p_tax_id_type,
         updated_at   = now()
   where id = p_staff_id;

  insert into ssn_access_log (user_id,user_email,action,staff_id,vendor_id,success)
    values (auth.uid(), r.email, 'edit', p_staff_id, v_vendor, true);

  return jsonb_build_object('success', true, 'last4', v_last4,
                            'vendor_id', v_vendor, 'tax_id_type', p_tax_id_type);
end;
$function$
;


-- ═══ public.save_vendor_tax_id(p_pin text, p_vendor_id uuid, p_new_tax_id text, p_tax_id_type text)
-- live md5: 5c3415816b57085a1e9fdfc9d12e70ca
-- live grants: anon=EXECUTE,authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE

CREATE OR REPLACE FUNCTION public.save_vendor_tax_id(p_pin text, p_vendor_id uuid, p_new_tax_id text, p_tax_id_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  r          user_profile%rowtype;
  v_attempts int;
  v_key      text;
  v_clean    text;
  v_enc      text;
  v_last4    text;
  v_staff    uuid;
begin
  if not _can_access_ssn() then
    return jsonb_build_object('error','not_authorized');
  end if;
  if not has_finance_access() then
    return jsonb_build_object('error','not_authorized');
  end if;

  select * into r from user_profile where id = auth.uid();
  if r.ssn_pin_hash is null then return jsonb_build_object('error','PIN_NOT_SET'); end if;
  if r.ssn_pin_locked_until is not null and r.ssn_pin_locked_until > now() then
    return jsonb_build_object('error','LOCKED');
  end if;

  if crypt(p_pin, r.ssn_pin_hash) <> r.ssn_pin_hash then
    update user_profile set ssn_pin_attempts = coalesce(ssn_pin_attempts,0)+1
      where id = auth.uid() returning ssn_pin_attempts into v_attempts;
    insert into ssn_access_log (user_id,user_email,action,vendor_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_vendor_id, false);
    if v_attempts >= 3 then
      update user_profile set ssn_pin_locked_until = now()+interval '15 minutes',
                              ssn_pin_attempts = 0
        where id = auth.uid();
      return jsonb_build_object('error','LOCKED');
    end if;
    return jsonb_build_object('error','INVALID_PIN','attempts_remaining', 3 - v_attempts);
  end if;

  update user_profile set ssn_pin_attempts = 0, ssn_pin_locked_until = null
    where id = auth.uid();

  if p_tax_id_type is null or p_tax_id_type not in ('ssn','itin','ein') then
    return jsonb_build_object('error','tax_id_type_required');
  end if;

  v_clean := regexp_replace(coalesce(p_new_tax_id,''), '\D', '', 'g');
  if v_clean !~ '^\d{9}$' then
    return jsonb_build_object('error','Tax ID must be exactly 9 digits');
  end if;

  select v.staff_id into v_staff from vendor v where v.id = p_vendor_id;
  if not found then
    return jsonb_build_object('error','vendor_not_found');
  end if;

  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'ssn_enc_key';
  v_enc   := encode(pgp_sym_encrypt(v_clean, v_key), 'base64');
  v_last4 := right(v_clean, 4);

  update vendor
     set tax_id_encrypted = v_enc,
         tax_id_last4     = v_last4,
         tax_id_type      = p_tax_id_type,
         updated_at       = now()
   where id = p_vendor_id;

  -- Keep the staff mirror in step when this vendor is a person we employ, so
  -- the two screens never disagree about the last 4.
  if v_staff is not null then
    update staff
       set tax_id_last4 = v_last4,
           tax_id_type  = p_tax_id_type,
           updated_at   = now()
     where id = v_staff;
  end if;

  insert into ssn_access_log (user_id,user_email,action,vendor_id,staff_id,success)
    values (auth.uid(), r.email, 'edit', p_vendor_id, v_staff, true);

  return jsonb_build_object('success', true, 'last4', v_last4,
                            'staff_id', v_staff, 'tax_id_type', p_tax_id_type);
end;
$function$
;


-- ═══ public.set_ssn_pin(p_current_pin text, p_new_pin text)
-- live md5: fd42c76a74f040c36944239297592b55
-- live grants: anon=EXECUTE,authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE,PUBLIC=EXECUTE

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
;


-- ═══ public.verify_ssn_pin(p_pin text, p_resident_id uuid, p_document_id uuid, p_vendor_id uuid)
-- live md5: cac47697f435ce245c1f27fc3cbe276d
-- live grants: anon=EXECUTE,authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE,PUBLIC=EXECUTE

CREATE OR REPLACE FUNCTION public.verify_ssn_pin(p_pin text, p_resident_id uuid DEFAULT NULL::uuid, p_document_id uuid DEFAULT NULL::uuid, p_vendor_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare r user_profile%rowtype; v_attempts int;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  select * into r from user_profile where id = auth.uid();
  if r.ssn_pin_hash is null then return jsonb_build_object('error','PIN_NOT_SET'); end if;
  if r.ssn_pin_locked_until is not null and r.ssn_pin_locked_until > now() then
    return jsonb_build_object('error','LOCKED');
  end if;
  if crypt(p_pin, r.ssn_pin_hash) = r.ssn_pin_hash then
    update user_profile set ssn_pin_attempts = 0, ssn_pin_locked_until = null where id = auth.uid();
    insert into ssn_access_log (user_id, user_email, action, resident_id, document_id, vendor_id, success)
      values (auth.uid(), r.email, 'reveal', p_resident_id, p_document_id, p_vendor_id, true);
    return jsonb_build_object('success', true);
  end if;
  update user_profile set ssn_pin_attempts = coalesce(ssn_pin_attempts,0) + 1 where id = auth.uid()
    returning ssn_pin_attempts into v_attempts;
  insert into ssn_access_log (user_id, user_email, action, resident_id, document_id, vendor_id, success)
    values (auth.uid(), r.email, 'pin_failed', p_resident_id, p_document_id, p_vendor_id, false);
  if v_attempts >= 3 then
    update user_profile set ssn_pin_locked_until = now() + interval '15 minutes', ssn_pin_attempts = 0 where id = auth.uid();
    return jsonb_build_object('error','LOCKED');
  end if;
  return jsonb_build_object('error','INVALID_PIN','attempts_remaining', 3 - v_attempts);
end; $function$
;

