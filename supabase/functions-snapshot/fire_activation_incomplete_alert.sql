CREATE OR REPLACE FUNCTION public.fire_activation_incomplete_alert(p_resident_id text, p_resident_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_ckey     text := 'activation_incomplete_' || coalesce(p_resident_id,'');
  v_existing uuid;
  v_id       uuid;
begin
  if coalesce(p_resident_id,'') = '' then
    return jsonb_build_object('status','skipped','reason','no resident_id');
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
    resident_id, triggered_at, triggered_by_action, context_key,
    title, description, action_url, source_entity_type, source_entity_id, escalation_status
  ) values (
    'activation_incomplete', 'placement', 'warning',
    'resident_services_coordinator', array['resident_services_coordinator'],
    nullif(p_resident_id,'')::uuid, now(), 'activation_wizard', v_ckey,
    'Activation incomplete — ' || coalesce(p_resident_name,''),
    'Resident activation was started but not completed. Finish the remaining activation steps.',
    '/residents/' || p_resident_id, 'resident', p_resident_id, 'none'
  ) returning id into v_id;

  return jsonb_build_object('status','created','id',v_id);
end;
$function$
