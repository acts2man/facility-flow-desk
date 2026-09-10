-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Vendor-side twin of save_staff_tax_id, for payees with NO linked staff row
-- (corporate EINs, and contractors who exist only as vendors).
--
-- TWO gates, not one. _can_access_ssn() is the SSN-vault gate; has_finance_access()
-- is the predicate behind the vendor table's own RLS policy. This function is
-- SECURITY DEFINER and therefore bypasses that policy, so the check has to be
-- restated here or this becomes a side door into vendor tax data for someone
-- who cannot open the Vendors page at all.
CREATE OR REPLACE FUNCTION public.save_vendor_tax_id(
  p_pin         text,
  p_vendor_id   uuid,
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
$fix$;

REVOKE ALL ON FUNCTION public.save_vendor_tax_id(text,uuid,text,text) FROM public;
GRANT EXECUTE ON FUNCTION public.save_vendor_tax_id(text,uuid,text,text) TO authenticated;

NOTIFY pgrst, 'reload schema';
