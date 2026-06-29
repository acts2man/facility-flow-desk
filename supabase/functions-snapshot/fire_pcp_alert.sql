CREATE OR REPLACE FUNCTION public.fire_pcp_alert(p_pcp_choice text, p_resident_id uuid, p_res_name text DEFAULT NULL::text, p_pcp_override_reason text DEFAULT NULL::text, p_cheema_appt_date date DEFAULT NULL::date, p_cheema_appt_time text DEFAULT NULL::text, p_pcp_appointment_date date DEFAULT NULL::date, p_pcp_appointment_time text DEFAULT NULL::text, p_current_pcp_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_context_key text;
  v_alert_type  text;
  v_severity    text;
  v_title       text;
  v_description text;
  v_existing    uuid;
  v_id          uuid;
begin
  if p_pcp_choice = 'override' then
    v_alert_type  := 'pcp_override';
    v_severity    := 'critical';
    v_context_key := 'pcp_override_' || p_resident_id::text;
    v_title       := 'PCP override pending review — ' || coalesce(p_res_name,'');
    v_description := 'PCP appointment bypassed via activation. Reason: '
                     || coalesce(p_pcp_override_reason,'(none given)') || '. Requires RSC review.';
  else
    v_alert_type  := 'pcp_appointment_scheduled';
    v_severity    := 'info';
    v_context_key := 'pcp_appt_' || p_resident_id::text;
    v_title       := 'PCP appointment recorded — ' || coalesce(p_res_name,'');
    v_description := 'PCP path: ' || coalesce(p_pcp_choice,'')
      || case when p_current_pcp_name    is not null then '. PCP: ' || p_current_pcp_name else '' end
      || case when p_pcp_appointment_date is not null then '. Appt: ' || p_pcp_appointment_date::text || ' ' || coalesce(p_pcp_appointment_time,'') else '' end
      || case when p_cheema_appt_date     is not null then '. Cheema appt: ' || p_cheema_appt_date::text || ' ' || coalesce(p_cheema_appt_time,'') else '' end;
  end if;

  -- idempotent: don't stack duplicate OPEN alerts for the same resident/context
  select id into v_existing
  from public.system_alert
  where context_key = v_context_key and resolved_at is null
  limit 1;
  if v_existing is not null then
    return jsonb_build_object('status','exists','id',v_existing);
  end if;

  insert into public.system_alert(
    alert_type, alert_domain, severity, assigned_role, notify_roles,
    resident_id, triggered_at, triggered_by_action, context_key,
    title, description, action_url, escalation_status
  ) values (
    v_alert_type, 'compliance', v_severity, 'resident_services_coordinator',
    array['resident_services_coordinator'],
    p_resident_id, now(), 'activation_wizard', v_context_key,
    v_title, v_description,
    '/residents/' || p_resident_id::text || '#pcp-section', 'none'
  ) returning id into v_id;

  return jsonb_build_object('status','created','id',v_id,'alert_type',v_alert_type);
end;
$function$
