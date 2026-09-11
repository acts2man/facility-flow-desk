-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- One call that VERIFIES the PIN, ENCRYPTS the number, and PERSISTS it.
--
-- WHY THIS EXISTS: edit_ssn() is a pure function — it returns {encrypted,last4}
-- and writes nothing, leaving persistence to the calling component. Any caller
-- that omits that step reports success and saves nothing, silently. This does
-- the whole job in one transaction so a saved tax id cannot be imagined.
--
-- edit_ssn is deliberately left untouched (resident / insurance-policy surfaces
-- still use it).
CREATE OR REPLACE FUNCTION public.save_staff_tax_id(
  p_pin         text,
  p_staff_id    uuid,
  p_new_tax_id  text,
  p_tax_id_type text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $fix$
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
$fix$;

REVOKE ALL ON FUNCTION public.save_staff_tax_id(text,uuid,text,text) FROM public;
GRANT EXECUTE ON FUNCTION public.save_staff_tax_id(text,uuid,text,text) TO authenticated;

NOTIFY pgrst, 'reload schema';
