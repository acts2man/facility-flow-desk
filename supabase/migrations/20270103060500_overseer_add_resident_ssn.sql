-- Administrator Overseer: add a resident's SSN on the Insurance tab when none is saved, and see the last four only.
-- Ticket TKT-01083. Answers recorded 2026-12-16: an overseer may add an SSN only when none exists, and she may see the last
-- four of one someone else entered. She never sees the full number: no PIN, no reveal (reveal_ssn / edit_ssn stay behind
-- _can_access_ssn(), which does not include home_overseer).
--
-- Who: the signed-in login must be an overseer (overseer__is_overseer()) and the policy's resident must be one she may open
-- (overseer_can_access_resident(), the same rule insurance_policy_overseer_home_lock uses to let her read the row).
-- What: writes insurance_policy.ssn_encrypted / ssn_last4 on ONE policy that has neither, encrypted exactly as edit_ssn()
-- does (pgp_sym_encrypt with the Vault key 'ssn_enc_key'), and one ssn_access_log row (action 'overseer_add').
-- Returns the last four only. Nothing else on the policy changes. A policy that already has a number is refused.

create or replace function public.overseer_add_resident_ssn(p_policy_id uuid, p_ssn text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_resident uuid;
  v_enc_now text;
  v_last4_now text;
  v_clean text;
  v_key text;
  v_email text;
begin
  if v_uid is null or not public.overseer__is_overseer() then
    raise exception 'Only an Administrator Overseer can use this.' using errcode = '42501';
  end if;

  select ip.resident_id, ip.ssn_encrypted, ip.ssn_last4
    into v_resident, v_enc_now, v_last4_now
    from public.insurance_policy ip
   where ip.id = p_policy_id
   for update;

  if not found or not public.overseer_can_access_resident(v_resident::text) then
    raise exception 'This resident is not in one of your homes.' using errcode = '42501';
  end if;

  if nullif(btrim(coalesce(v_enc_now, '')), '') is not null or nullif(btrim(coalesce(v_last4_now, '')), '') is not null then
    return jsonb_build_object('error', 'already_set', 'last4', v_last4_now);
  end if;

  v_clean := regexp_replace(coalesce(p_ssn, ''), '\D', '', 'g');
  if v_clean !~ '^\d{9}$' then
    return jsonb_build_object('error', 'SSN must be exactly 9 digits');
  end if;

  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'ssn_enc_key';
  if v_key is null then
    raise exception 'SSN key is not configured.';
  end if;

  update public.insurance_policy
     set ssn_encrypted = encode(pgp_sym_encrypt(v_clean, v_key), 'base64'),
         ssn_last4 = right(v_clean, 4),
         updated_at = now()
   where id = p_policy_id;

  select email into v_email from public.user_profile where id = v_uid;
  insert into public.ssn_access_log (user_id, user_email, action, resident_id, policy_id, success)
  values (v_uid, v_email, 'overseer_add', v_resident, p_policy_id, true);

  return jsonb_build_object('success', true, 'last4', right(v_clean, 4));
end;
$$;

revoke all on function public.overseer_add_resident_ssn(uuid, text) from public;
revoke all on function public.overseer_add_resident_ssn(uuid, text) from anon;
grant execute on function public.overseer_add_resident_ssn(uuid, text) to authenticated;

comment on function public.overseer_add_resident_ssn(uuid, text) is
  'TKT-01083: an Administrator Overseer adds a resident SSN on an insurance policy that has none (her homes only, no PIN); returns last four only.';
