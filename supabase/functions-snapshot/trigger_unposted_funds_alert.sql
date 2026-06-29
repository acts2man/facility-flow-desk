CREATE OR REPLACE FUNCTION public.trigger_unposted_funds_alert(p_payment_id text, p_llc_id text DEFAULT NULL::text, p_resident_id text DEFAULT NULL::text, p_amount numeric DEFAULT NULL::numeric, p_invoice_id text DEFAULT NULL::text, p_facility_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_ckey     text := 'unposted_funds_' || coalesce(p_payment_id,'');
  v_existing uuid;
  v_id       uuid;
begin
  if coalesce(p_payment_id,'') = '' then
    return jsonb_build_object('status','skipped','reason','no payment_id');
  end if;

  select id into v_existing
  from public.system_alert
  where context_key = v_ckey and resolved_at is null
  limit 1;
  if v_existing is not null then
    return jsonb_build_object('status','exists','id',v_existing);
  end if;

  insert into public.system_alert(
    alert_type, alert_domain, severity, assigned_role, notify_roles,
    resident_id, facility_id, llc_id, triggered_at, triggered_by_action, context_key,
    title, description, action_url, source_entity_type, source_entity_id, escalation_status
  ) values (
    'unposted_funds', 'billing', 'warning',
    'accounting_manager', array['accounting_manager'],
    nullif(p_resident_id,'')::uuid, nullif(p_facility_id,'')::uuid, nullif(p_llc_id,''),
    now(), 'post_payment', v_ckey,
    'Unposted funds' || case when p_amount is not null then ' — $' || trim(to_char(p_amount,'FM999990.00')) else '' end,
    'A payment was recorded but not posted to an invoice. Review and apply it.'
      || case when p_invoice_id is not null then ' Invoice: ' || p_invoice_id else '' end,
    case when p_resident_id is not null then '/residents/' || p_resident_id || '#billing' else '/billing' end,
    'invoice', p_invoice_id, 'none'
  ) returning id into v_id;

  return jsonb_build_object('status','created','id',v_id);
end;
$function$
