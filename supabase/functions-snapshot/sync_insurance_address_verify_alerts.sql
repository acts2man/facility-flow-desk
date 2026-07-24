CREATE OR REPLACE FUNCTION public.sync_insurance_address_verify_alerts()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare res_count int := 0; upd_count int := 0; ins_count int := 0; n int;
begin
  ---------- PHASE 1: auto-resolve alerts whose condition has cleared ----------
  update public.system_alert sa
  set resolved_at = now(),
      resolved_by = 'sync_insurance_address_verify_alerts',
      resolved_notes = 'Auto-resolved: Medi-Cal address no longer needs verification this cycle (verified or renewal date moved).',
      updated_at = now()
  where sa.alert_domain = 'insurance'
    and sa.alert_type = 'medi_cal_address_verify'
    and sa.resolved_at is null
    and not exists (
      select 1
      from public.insurance_policy ip
      where 'medi_cal_addr_' || ip.id::text = sa.context_key
        and ip.policy_name ilike '%medi-cal%'
        and ip.insurance_expiration_date is not null
        and (ip.insurance_expiration_date - (now() at time zone 'America/Los_Angeles')::date) between 0 and 90
        and not (ip.address_verified_at is not null
                 and ip.address_verified_at::date >= (ip.insurance_expiration_date - 90))
    );
  get diagnostics n = row_count; res_count := res_count + n;

  ---------- PHASE 2: keep any open alert fresh ----------
  update public.system_alert sa
  set title = s.title,
      description = s.description,
      resident_id = s.rid,
      source_entity_type = 'insurance_policy',
      source_entity_id = s.policy_id,
      triggered_at = now(),
      updated_at = now()
  from (
    select ip.id::text policy_id, ip.resident_id rid,
           'medi_cal_addr_' || ip.id::text ckey,
           'Verify Medi-Cal mailing address — ' ||
             trim(coalesce(res.first_name,'') || ' ' || coalesce(res.last_name,'')) title,
           'Medi-Cal (' || ip.policy_name || ') renews ' || ip.insurance_expiration_date::text ||
             ' (' || (ip.insurance_expiration_date - (now() at time zone 'America/Los_Angeles')::date)::text ||
             ' days). Confirm the resident''s mailing address on file with Medi-Cal is correct so the renewal packet is not mailed to the wrong address.' description
    from public.insurance_policy ip
    join public.resident res on res.id = ip.resident_id
    where ip.policy_name ilike '%medi-cal%'
      and ip.insurance_expiration_date is not null
      and (ip.insurance_expiration_date - (now() at time zone 'America/Los_Angeles')::date) between 0 and 90
      and not (ip.address_verified_at is not null
               and ip.address_verified_at::date >= (ip.insurance_expiration_date - 90))
  ) s
  where sa.context_key = s.ckey
    and sa.alert_domain = 'insurance'
    and sa.alert_type = 'medi_cal_address_verify'
    and sa.resolved_at is null;
  get diagnostics n = row_count; upd_count := upd_count + n;

  ---------- PHASE 3: insert a new alert where one isn't already open ----------
  insert into public.system_alert
    (alert_domain, alert_type, severity, assigned_role, notify_roles, resident_id, facility_id, llc_id,
     triggered_at, triggered_by_action, context_key, title, description, action_url,
     source_entity_type, source_entity_id, escalation_status)
  select 'insurance', 'medi_cal_address_verify', 'warning',
         'resident_services_coordinator',
         array['resident_services_coordinator','accounting_manager','home_admin'],
         s.rid, s.fac, s.llc, now(),
         'sync_insurance_address_verify_alerts', s.ckey, s.title, s.description, '/residents/' || s.rid::text,
         'insurance_policy', s.policy_id, 'none'
  from (
    select ip.id::text policy_id, ip.resident_id rid,
           res.assigned_facility_id fac, res.llc_id llc,
           'medi_cal_addr_' || ip.id::text ckey,
           'Verify Medi-Cal mailing address — ' ||
             trim(coalesce(res.first_name,'') || ' ' || coalesce(res.last_name,'')) title,
           'Medi-Cal (' || ip.policy_name || ') renews ' || ip.insurance_expiration_date::text ||
             ' (' || (ip.insurance_expiration_date - (now() at time zone 'America/Los_Angeles')::date)::text ||
             ' days). Confirm the resident''s mailing address on file with Medi-Cal is correct so the renewal packet is not mailed to the wrong address.' description
    from public.insurance_policy ip
    join public.resident res on res.id = ip.resident_id
    where ip.policy_name ilike '%medi-cal%'
      and ip.insurance_expiration_date is not null
      and (ip.insurance_expiration_date - (now() at time zone 'America/Los_Angeles')::date) between 0 and 90
      and not (ip.address_verified_at is not null
               and ip.address_verified_at::date >= (ip.insurance_expiration_date - 90))
  ) s
  where not exists (
    select 1 from public.system_alert sa
    where sa.context_key = s.ckey
      and sa.alert_domain = 'insurance'
      and sa.alert_type = 'medi_cal_address_verify'
      and sa.resolved_at is null
  );
  get diagnostics n = row_count; ins_count := ins_count + n;

  return format('Medi-Cal address-verify alerts — inserted %s, refreshed %s, auto-resolved %s.', ins_count, upd_count, res_count);
end;
$function$
