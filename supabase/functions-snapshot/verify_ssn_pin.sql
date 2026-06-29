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
