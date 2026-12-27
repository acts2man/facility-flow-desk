-- Administrator Overseer: a narrow save path for the PCP, dentist and language/mobility fields (owner decision 2026-12-04:
-- overseers use the staff PCP & Transportation tab; migration 20261227063000 then closed direct resident writes to her).
-- She may change ONLY the whitelisted columns, ONLY for a resident in one of her own homes. Everything else on the resident
-- record stays closed to her (no resident UPDATE policy covers her). The usual audit entry is written by the existing
-- trg_audit_resident trigger (field-level old/new), because this function updates public.resident.
create or replace function public.overseer_resident_fields_save(p_resident uuid, p_group text, p_fields jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_allowed text[];
  v_key text;
  v_sets text := '';
  v_n int;
  v_email text;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if not exists (select 1 from public.user_profile up where up.id = auth.uid() and coalesce(up.is_active, false)) then
    raise exception 'inactive login' using errcode = '42501';
  end if;
  -- Only the Administrator Overseer uses this path; every other seat writes the resident row under its own policy.
  if not (select public.overseer_lock_applies()) then
    raise exception 'this save path is for the Administrator Overseer' using errcode = '42501';
  end if;
  if not public.overseer_can_access_resident(p_resident::text) then
    raise exception 'resident is not in one of your homes' using errcode = '42501';
  end if;

  v_allowed := case p_group
    when 'pcp' then array['pcp_status','cheema_pcp','cheema_appt_date','cheema_appt_time','pcp_address','current_pcp_name','current_pcp_phone',
      'pcp_appointment_date','pcp_appointment_time','pcp_override_reason','pcp_override_reason_category','pcp_override_expires_at','pcp_notes']
    when 'dentist' then array['dentist_name','dentist_address','dentist_phone','dentist_notes']
    when 'language' then array['language_read','ambulatory_status']
    else null end;
  if v_allowed is null then raise exception 'unknown group %', p_group using errcode = '22023'; end if;
  if p_fields is null or jsonb_typeof(p_fields) <> 'object' or p_fields = '{}'::jsonb then
    raise exception 'nothing to save' using errcode = '22023';
  end if;

  for v_key in select jsonb_object_keys(p_fields) loop
    if not (v_key = any (v_allowed)) then
      raise exception 'field % may not be changed here', v_key using errcode = '42501';
    end if;
    v_sets := v_sets || case when v_sets = '' then '' else ', ' end || format('%I = r.%I', v_key, v_key);
  end loop;

  -- A bypass is stamped by the database (who and when), never taken from the browser.
  if p_group = 'pcp' then
    if p_fields ->> 'pcp_status' = 'override' then
      select up.email into v_email from public.user_profile up where up.id = auth.uid();
      v_sets := v_sets || format(', pcp_override_by = %L, pcp_override_date = now(), pcp_override_resolved_at = null', coalesce(v_email, 'staff'));
    end if;
  end if;

  execute format('update public.resident x set %s from (select (jsonb_populate_record(null::public.resident, $2)).*) r where x.id = $1', v_sets)
    using p_resident, p_fields;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'resident not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('ok', true, 'group', p_group, 'fields', (select jsonb_agg(k) from jsonb_object_keys(p_fields) k));
end $$;

revoke all on function public.overseer_resident_fields_save(uuid, text, jsonb) from public, anon;
grant execute on function public.overseer_resident_fields_save(uuid, text, jsonb) to authenticated, service_role;
comment on function public.overseer_resident_fields_save(uuid, text, jsonb) is
  'Overseer-only narrow write of PCP / dentist / language fields on residents in her own homes. Audited by trg_audit_resident.';
notify pgrst, 'reload schema';
