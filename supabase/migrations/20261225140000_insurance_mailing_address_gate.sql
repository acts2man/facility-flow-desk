-- save_insurance_mailing_address: role gate + server-set "confirmed by".
-- Before: any active login could overwrite any resident's Medi-Cal mailing address (guard only checked "active login"
-- and, for overseers, their own homes), and the "confirmed by" name was caller-supplied text.
-- Now (owner decision 2026-12-23): primary OR additional role of resident_services_coordinator, accounting_manager,
-- home_admin, executive_director, app_manager (same list as canVerifyInsuranceAddress() in permissions.js), or a platform
-- admin (is_exec()). Overseers are not on the list (the button is hidden for them; InsuranceTab is the only caller).
-- "Confirmed by" is built here from the signed-in login: "Leadership" for executive_director / app_manager / platform
-- admin (never a person's name), otherwise display name, else first + last, else e-mail. p_saved_by is kept in the
-- signature so the client keeps working, but is only used when no login is present (service role / SQL).
-- Rollback: put the guard block of 20261212191350_ungated_writers_gate.sql back (create or replace).

create or replace function public.save_insurance_mailing_address(p_policy_id uuid, p_mailing_address text, p_source text, p_saved_by text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare v_policy record; v_resolved int := 0; v_addr text; v_src text; v_by text;
begin
  -- >>> access guard
  if auth.uid() is not null then
    if not exists (select 1 from public.user_profile up where up.id = auth.uid() and up.is_active = true) then
      raise exception 'not authorized' using errcode = '42501';
    end if;
    if not (public._has_functional_role(array['resident_services_coordinator','accounting_manager','home_admin','executive_director','app_manager'])
            or public.is_exec()) then
      raise exception 'not authorized' using errcode = '42501';
    end if;
    -- A locked overseer who also holds a listed backup role still only reaches her own homes' residents.
    if public.overseer_lock_applies()
       and not exists (select 1 from public.insurance_policy ip
                        where ip.id = p_policy_id and public.overseer_can_access_resident(ip.resident_id::text)) then
      raise exception 'not authorized' using errcode = '42501';
    end if;
    if public._has_functional_role(array['executive_director','app_manager']) or public.is_exec() then
      v_by := 'Leadership';
    else
      select coalesce(nullif(trim(up.display_name), ''),
                      nullif(trim(coalesce(up.first_name,'') || ' ' || coalesce(up.last_name,'')), ''),
                      up.email)
        into v_by from public.user_profile up where up.id = auth.uid();
    end if;
  else
    v_by := nullif(trim(p_saved_by), '');
  end if;
  v_by := coalesce(v_by, 'System');
  -- <<< access guard
  v_addr := nullif(trim(coalesce(p_mailing_address, '')), '');
  if v_addr is null then
    return jsonb_build_object('ok', false, 'error', 'A mailing address is required before the alert can clear.');
  end if;

  v_src := case when lower(coalesce(p_source, '')) = 'other' then 'other' else 'home' end;

  update public.insurance_policy
  set mailing_address = v_addr,
      mailing_address_source = v_src,
      address_verified_at = now(),
      address_verified_by = v_by,
      updated_at = now()
  where id = p_policy_id
  returning * into v_policy;

  if v_policy.id is null then
    return jsonb_build_object('ok', false, 'error', 'policy not found');
  end if;

  update public.system_alert
  set resolved_at = now(),
      resolved_by = v_by,
      resolved_notes = 'Medi-Cal mailing address saved (' || v_src || ') by ' || v_by || ' via Insurance tab.',
      updated_at = now()
  where context_key = 'medi_cal_addr_' || p_policy_id::text
    and alert_type = 'medi_cal_address_verify'
    and alert_domain = 'insurance'
    and resolved_at is null;
  get diagnostics v_resolved = row_count;

  return jsonb_build_object(
    'ok', true,
    'policy_id', v_policy.id,
    'mailing_address', v_policy.mailing_address,
    'mailing_address_source', v_policy.mailing_address_source,
    'address_verified_at', v_policy.address_verified_at,
    'address_verified_by', v_policy.address_verified_by,
    'alerts_resolved', v_resolved
  );
end;
$fn$;

revoke all on function public.save_insurance_mailing_address(uuid, text, text, text) from public, anon;
grant execute on function public.save_insurance_mailing_address(uuid, text, text, text) to authenticated, service_role;
