-- ONE PIN for everything: 6 digits, stored only in sensitive_doc_pin,
-- 5 wrong tries -> locked 15 minutes, one exec reset.
--
-- Builds on 20261007021930_pin_locked_sensitive_documents.sql (which created
-- sensitive_doc_pin, _check_sensitive_doc_pin and the status/set/verify/reset
-- RPCs). That file is not edited.
--
-- What this changes:
--   1. _check_sensitive_doc_pin also returns attempt_failed = true when THIS
--      call was a wrong PIN, so callers can keep writing their own
--      'pin_failed' row exactly as before. Nothing else in it changes.
--   2. The 11 function bodies that had their own copy of the old 4-digit,
--      3-try check now call _check_sensitive_doc_pin instead. Only that PIN
--      block changes: names, arguments, return shapes, role checks, and the
--      SSN / tax-ID / secret / credential logic are copied from live
--      (pg_get_functiondef, 2026-10-07; full copies kept in
--      supabase/rollback/20261007_one_pin_live_functions_before.sql).
--        edit_ssn, reveal_ssn, save_staff_tax_id, save_vendor_tax_id,
--        reveal_admin_secret, save_admin_secret,
--        reveal_facility_credential (2 overloads),
--        save_facility_credential (2 overloads), verify_ssn_pin
--   3. The old PIN RPC names stay, as pass-throughs, so every screen that
--      calls them keeps working: get_ssn_pin_status -> sensitive_doc_pin_status,
--      set_ssn_pin -> set_sensitive_doc_pin, admin_reset_ssn_pin ->
--      admin_reset_sensitive_doc_pin, verify_ssn_pin -> the shared check.
--      All four become SECURITY DEFINER, because the PIN table has no grants
--      for anon/authenticated. Existing grants are kept (CREATE OR REPLACE).
--   4. The old 4-digit PINs are cleared: user_profile.ssn_pin_hash /
--      ssn_pin_attempts / ssn_pin_locked_until are set to null/0 for everyone
--      who has one (5 people on 2026-10-07). A row per person goes to
--      ssn_access_log so the reason is on record. Hashes can't be converted
--      to 6 digits; each person sets a new PIN the first time they need one.
--      The columns are left in place (always null from here on) and dropped
--      in a later migration.
--
-- Not changed: _can_access_ssn (same role list as _can_access_sensitive_docs),
-- ssn_access_log history, credential_access_log, every grant, public file
-- links on Cheema / Social Security Card documents (handled separately).

-- ── 1. Shared check: add attempt_failed ─────────────────────────────────────
create or replace function public._check_sensitive_doc_pin(
  p_pin text, p_purpose text, p_resident_id uuid, p_document_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c_max_attempts constant int      := 5;
  c_lock         constant interval := interval '15 minutes';
  v_uid   uuid := auth.uid();
  v_email text;
  r       sensitive_doc_pin%rowtype;
  v_attempts int;
begin
  select email into v_email from user_profile where id = v_uid;
  select * into r from sensitive_doc_pin where user_id = v_uid for update;
  if not found then
    return jsonb_build_object('error', 'PIN_NOT_SET');
  end if;

  if r.locked_until is not null and r.locked_until > now() then
    insert into sensitive_doc_access_log (user_id, user_email, action, purpose, resident_id, document_id, success)
    values (v_uid, v_email, 'locked', p_purpose, p_resident_id, p_document_id, false);
    return jsonb_build_object('error', 'LOCKED', 'locked_until', r.locked_until);
  end if;

  if p_pin ~ '^\d{6}$' and extensions.crypt(p_pin, r.pin_hash) = r.pin_hash then
    update sensitive_doc_pin set failed_attempts = 0, locked_until = null where user_id = v_uid;
    insert into sensitive_doc_access_log (user_id, user_email, action, purpose, resident_id, document_id, success)
    values (v_uid, v_email, 'unlock', p_purpose, p_resident_id, p_document_id, true);
    return jsonb_build_object('success', true);
  end if;

  update sensitive_doc_pin set failed_attempts = failed_attempts + 1, locked_until = null
   where user_id = v_uid returning failed_attempts into v_attempts;
  insert into sensitive_doc_access_log (user_id, user_email, action, purpose, resident_id, document_id, success)
  values (v_uid, v_email, 'pin_failed', p_purpose, p_resident_id, p_document_id, false);

  if v_attempts >= c_max_attempts then
    update sensitive_doc_pin set failed_attempts = 0, locked_until = now() + c_lock
     where user_id = v_uid returning locked_until into r.locked_until;
    insert into sensitive_doc_access_log (user_id, user_email, action, purpose, resident_id, document_id, success)
    values (v_uid, v_email, 'locked', p_purpose, p_resident_id, p_document_id, false);
    return jsonb_build_object('error', 'LOCKED', 'locked_until', r.locked_until, 'attempt_failed', true);
  end if;

  return jsonb_build_object('error', 'INVALID_PIN', 'attempts_remaining', c_max_attempts - v_attempts,
                            'attempt_failed', true);
end;
$$;

-- The edge function's verify RPC hands the check's answer straight back;
-- keep the internal attempt_failed flag out of what it returns.
create or replace function public.verify_sensitive_doc_pin(
  p_pin text, p_purpose text, p_resident_id uuid default null, p_document_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not _can_access_sensitive_docs() then
    return jsonb_build_object('error', 'not_authorized');
  end if;
  if p_purpose is null or p_purpose not in ('view', 'upload', 'delete') then
    return jsonb_build_object('error', 'invalid_purpose');
  end if;
  return _check_sensitive_doc_pin(p_pin, p_purpose, p_resident_id, p_document_id) - 'attempt_failed';
end;
$$;

-- set_sensitive_doc_pin returns the check's answer on a wrong current PIN.
create or replace function public.set_sensitive_doc_pin(
  p_current_pin text default null, p_new_pin text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
  v_check jsonb;
begin
  if not _can_access_sensitive_docs() then
    return jsonb_build_object('error', 'not_authorized');
  end if;
  if p_new_pin is null or p_new_pin !~ '^\d{6}$' then
    return jsonb_build_object('error', 'PIN must be exactly 6 digits');
  end if;

  if exists (select 1 from sensitive_doc_pin where user_id = v_uid) then
    v_check := _check_sensitive_doc_pin(p_current_pin, 'pin_change', null, null);
    if v_check ? 'error' then
      return v_check - 'attempt_failed';
    end if;
  end if;

  insert into sensitive_doc_pin (user_id, pin_hash, failed_attempts, locked_until, updated_at)
  values (v_uid, extensions.crypt(p_new_pin, extensions.gen_salt('bf', 10)), 0, null, now())
  on conflict (user_id) do update
    set pin_hash = excluded.pin_hash, failed_attempts = 0, locked_until = null, updated_at = now();

  select email into v_email from user_profile where id = v_uid;
  insert into sensitive_doc_access_log (user_id, user_email, action, success)
  values (v_uid, v_email, 'pin_set', true);
  return jsonb_build_object('success', true);
end;
$$;

-- ── 2. The 11 bodies: only the PIN block changes ────────────────────────────

CREATE OR REPLACE FUNCTION public.edit_ssn(p_pin text, p_new_ssn text DEFAULT NULL::text, p_resident_id uuid DEFAULT NULL::uuid, p_policy_id uuid DEFAULT NULL::uuid, p_staff_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_check jsonb; v_key text; v_clean text; v_enc text;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  select * into r from user_profile where id = auth.uid();
  v_check := _check_sensitive_doc_pin(p_pin, 'ssn_edit', p_resident_id, null);

  if not (v_check ? 'error') then
    v_clean := regexp_replace(coalesce(p_new_ssn,''), '\D', '', 'g');
    if v_clean !~ '^\d{9}$' then
      return jsonb_build_object('error','SSN must be exactly 9 digits'); end if;
    select decrypted_secret into v_key from vault.decrypted_secrets where name = 'ssn_enc_key';
    v_enc := encode(pgp_sym_encrypt(v_clean, v_key), 'base64');
    insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,staff_id,success)
      values (auth.uid(), r.email, 'edit', p_resident_id, p_policy_id, p_staff_id, true);
    return jsonb_build_object('encrypted', v_enc, 'last4', right(v_clean,4));
  end if;

  if coalesce((v_check->>'attempt_failed')::boolean, false) then
  insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,staff_id,success)
    values (auth.uid(), r.email, 'pin_failed', p_resident_id, p_policy_id, p_staff_id, false);
  end if;
  return v_check - 'attempt_failed';
end; $function$;

CREATE OR REPLACE FUNCTION public.reveal_ssn(p_pin text, p_encrypted text DEFAULT NULL::text, p_resident_id uuid DEFAULT NULL::uuid, p_policy_id uuid DEFAULT NULL::uuid, p_staff_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_check jsonb; v_key text; v_ssn text;
        v_enc text; v_vendor_id uuid;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  select * into r from user_profile where id = auth.uid();
  v_check := _check_sensitive_doc_pin(p_pin, 'ssn_reveal', p_resident_id, null);

  if not (v_check ? 'error') then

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

  if coalesce((v_check->>'attempt_failed')::boolean, false) then
  insert into ssn_access_log (user_id,user_email,action,resident_id,policy_id,staff_id,success)
    values (auth.uid(), r.email, 'pin_failed', p_resident_id, p_policy_id, p_staff_id, false);
  end if;
  return v_check - 'attempt_failed';
end; $function$;

CREATE OR REPLACE FUNCTION public.save_staff_tax_id(p_pin text, p_staff_id uuid, p_new_tax_id text, p_tax_id_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  r          user_profile%rowtype;
  v_check    jsonb;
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
  -- One shared PIN (sensitive_doc_pin): 6 digits, 5 tries, then 15 minutes.
  v_check := _check_sensitive_doc_pin(p_pin, 'staff_tax_id_save', null, null);
  if v_check ? 'error' then
    if coalesce((v_check->>'attempt_failed')::boolean, false) then
    insert into ssn_access_log (user_id,user_email,action,staff_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_staff_id, false);
    end if;
    return v_check - 'attempt_failed';
  end if;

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
$function$;

CREATE OR REPLACE FUNCTION public.save_vendor_tax_id(p_pin text, p_vendor_id uuid, p_new_tax_id text, p_tax_id_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  r          user_profile%rowtype;
  v_check    jsonb;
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
  v_check := _check_sensitive_doc_pin(p_pin, 'vendor_tax_id_save', null, null);
  if v_check ? 'error' then
    if coalesce((v_check->>'attempt_failed')::boolean, false) then
    insert into ssn_access_log (user_id,user_email,action,vendor_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_vendor_id, false);
    end if;
    return v_check - 'attempt_failed';
  end if;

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
$function$;

CREATE OR REPLACE FUNCTION public.reveal_admin_secret(p_pin text, p_id uuid, p_field text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_key text; v_enc text; v_val text; v_check jsonb;
begin
  if not public.is_exec() then return jsonb_build_object('error','not_authorized'); end if;
  if p_field not in ('ssn','bank_account','bank_routing') then
    return jsonb_build_object('error','bad_field'); end if;

  select * into r from user_profile where id = auth.uid();
  v_check := _check_sensitive_doc_pin(p_pin, 'admin_secret_reveal', null, null);
  if v_check ? 'error' then
    if coalesce((v_check->>'attempt_failed')::boolean, false) then
    insert into ssn_access_log (user_id,user_email,action,admin_personnel_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_id, false);
    end if;
    return v_check - 'attempt_failed';
  end if;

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
end; $function$;

CREATE OR REPLACE FUNCTION public.save_admin_secret(p_pin text, p_id uuid, p_field text, p_value text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_key text; v_enc text; v_last4 text; v_check jsonb;
begin
  if not public.is_exec() then return jsonb_build_object('error','not_authorized'); end if;
  if p_field not in ('ssn','bank_account','bank_routing') then
    return jsonb_build_object('error','bad_field'); end if;

  select * into r from user_profile where id = auth.uid();
  v_check := _check_sensitive_doc_pin(p_pin, 'admin_secret_save', null, null);
  if v_check ? 'error' then
    if coalesce((v_check->>'attempt_failed')::boolean, false) then
    insert into ssn_access_log (user_id,user_email,action,admin_personnel_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_id, false);
    end if;
    return v_check - 'attempt_failed';
  end if;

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
end; $function$;

CREATE OR REPLACE FUNCTION public.reveal_facility_credential(p_pin text, p_target text, p_record_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_check jsonb; v_key text; v_enc text; v_fac uuid; v_pw text;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  if p_target not in ('utility','license') then return jsonb_build_object('error','bad_target'); end if;

  select * into r from user_profile where id = auth.uid();
  v_check := _check_sensitive_doc_pin(p_pin, 'facility_credential_reveal', null, null);
  if v_check ? 'error' then
    if coalesce((v_check->>'attempt_failed')::boolean, false) then
    insert into credential_access_log (user_id,user_email,action,target_table,record_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_target, p_record_id, false);
    end if;
    return v_check - 'attempt_failed';
  end if;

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

CREATE OR REPLACE FUNCTION public.reveal_facility_credential(p_pin text, p_target text, p_record_id uuid, p_field text DEFAULT 'password'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_check jsonb; v_key text; v_enc text; v_fac uuid; v_val text;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  if p_target not in ('utility','license') then return jsonb_build_object('error','bad_target'); end if;
  if p_field not in ('password','security_qa') then return jsonb_build_object('error','bad_field'); end if;

  select * into r from user_profile where id = auth.uid();
  v_check := _check_sensitive_doc_pin(p_pin, 'facility_credential_reveal', null, null);
  if v_check ? 'error' then
    if coalesce((v_check->>'attempt_failed')::boolean, false) then
    insert into credential_access_log (user_id,user_email,action,target_table,record_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_target, p_record_id, false);
    end if;
    return v_check - 'attempt_failed';
  end if;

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

CREATE OR REPLACE FUNCTION public.save_facility_credential(p_pin text, p_target text, p_record_id uuid, p_password text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_check jsonb; v_key text; v_enc text; v_fac uuid;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  if p_target not in ('utility','license') then return jsonb_build_object('error','bad_target'); end if;

  select * into r from user_profile where id = auth.uid();
  v_check := _check_sensitive_doc_pin(p_pin, 'facility_credential_save', null, null);
  if v_check ? 'error' then
    if coalesce((v_check->>'attempt_failed')::boolean, false) then
    insert into credential_access_log (user_id,user_email,action,target_table,record_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_target, p_record_id, false);
    end if;
    return v_check - 'attempt_failed';
  end if;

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

CREATE OR REPLACE FUNCTION public.save_facility_credential(p_pin text, p_target text, p_record_id uuid, p_password text, p_field text DEFAULT 'password'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r user_profile%rowtype; v_check jsonb; v_key text; v_enc text; v_fac uuid;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  if p_target not in ('utility','license') then return jsonb_build_object('error','bad_target'); end if;
  if p_field not in ('password','security_qa') then return jsonb_build_object('error','bad_field'); end if;

  select * into r from user_profile where id = auth.uid();
  v_check := _check_sensitive_doc_pin(p_pin, 'facility_credential_save', null, null);
  if v_check ? 'error' then
    if coalesce((v_check->>'attempt_failed')::boolean, false) then
    insert into credential_access_log (user_id,user_email,action,target_table,record_id,success)
      values (auth.uid(), r.email, 'pin_failed', p_target, p_record_id, false);
    end if;
    return v_check - 'attempt_failed';
  end if;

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

-- ── 3. Old PIN RPC names: pass-throughs to the one PIN ──────────────────────
-- verify_ssn_pin is the gate the Cheema / Social Security Card document link
-- and the W-9 viewer call. Same arguments, same { success } / { error } shape,
-- same ssn_access_log rows; the PIN itself is now the shared one.
CREATE OR REPLACE FUNCTION public.verify_ssn_pin(p_pin text, p_resident_id uuid DEFAULT NULL::uuid, p_document_id uuid DEFAULT NULL::uuid, p_vendor_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare r user_profile%rowtype; v_check jsonb;
begin
  if not _can_access_ssn() then return jsonb_build_object('error','not_authorized'); end if;
  select * into r from user_profile where id = auth.uid();
  v_check := _check_sensitive_doc_pin(p_pin, 'ssn_pin_verify', p_resident_id, p_document_id);
  if not (v_check ? 'error') then
    insert into ssn_access_log (user_id, user_email, action, resident_id, document_id, vendor_id, success)
      values (auth.uid(), r.email, 'reveal', p_resident_id, p_document_id, p_vendor_id, true);
    return jsonb_build_object('success', true);
  end if;
  if coalesce((v_check->>'attempt_failed')::boolean, false) then
  insert into ssn_access_log (user_id, user_email, action, resident_id, document_id, vendor_id, success)
    values (auth.uid(), r.email, 'pin_failed', p_resident_id, p_document_id, p_vendor_id, false);
  end if;
  return v_check - 'attempt_failed';
end; $function$;

-- { can_access, has_pin, locked, locked_until } — same keys as before.
CREATE OR REPLACE FUNCTION public.get_ssn_pin_status()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select public.sensitive_doc_pin_status();
$function$;

-- { success: true } or { error: '<message>' } — same shape. The rule is now
-- 6 digits, and a wrong current PIN counts toward the shared lockout.
CREATE OR REPLACE FUNCTION public.set_ssn_pin(p_current_pin text DEFAULT NULL::text, p_new_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  return public.set_sensitive_doc_pin(p_current_pin, p_new_pin);
end; $function$;

-- Exec-only. { success, email, had_pin } or { error } — same shape. The ONE
-- reset: clears the shared PIN and its lockout.
CREATE OR REPLACE FUNCTION public.admin_reset_ssn_pin(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  return public.admin_reset_sensitive_doc_pin(p_user_id);
end; $function$;

-- ── 4. Clear the old 4-digit PINs ───────────────────────────────────────────
insert into ssn_access_log (user_id, user_email, action, success)
select id, email, 'pin_cleared_for_6_digit_pin', true
  from user_profile
 where ssn_pin_hash is not null;

update user_profile
   set ssn_pin_hash = null, ssn_pin_attempts = 0, ssn_pin_locked_until = null
 where ssn_pin_hash is not null
    or coalesce(ssn_pin_attempts, 0) <> 0
    or ssn_pin_locked_until is not null;

comment on column public.user_profile.ssn_pin_hash is
  'RETIRED 2026-10-07: the PIN lives in sensitive_doc_pin. Always null; nothing reads it. Drop in a later migration.';
comment on column public.user_profile.ssn_pin_attempts is
  'RETIRED 2026-10-07: see sensitive_doc_pin.failed_attempts. Drop in a later migration.';
comment on column public.user_profile.ssn_pin_locked_until is
  'RETIRED 2026-10-07: see sensitive_doc_pin.locked_until. Drop in a later migration.';

notify pgrst, 'reload schema';
