CREATE OR REPLACE FUNCTION public.sync_income_followup_alerts()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare res_count int := 0; ins_count int := 0; n int;
begin
  -- auto-resolve income follow-up alerts that are no longer overdue
  update public.system_alert sa
  set resolved_at = now(), resolved_by = 'sync_income_followup_alerts',
      resolved_notes = 'Auto-resolved: income follow-up no longer overdue', updated_at = now()
  where sa.alert_domain = 'compliance' and sa.resolved_at is null
    and sa.context_key like 'income\_followup\_%'
    and not exists (
      select 1 from public.resident r
      where 'income_followup_'||r.id = sa.context_key
        and r.income_setup_status = 'submitted_to_payee'
        and r.income_followup_date is not null
        and r.income_followup_date < (now() at time zone 'America/Los_Angeles')::date
    );
  get diagnostics n = row_count; res_count := n;

  -- insert a follow-up alert for each overdue resident that has no open one
  insert into public.system_alert
    (alert_domain, alert_type, severity, assigned_role, notify_roles, resident_id, facility_id, llc_id,
     triggered_at, triggered_by_action, context_key, title, description, action_url,
     source_entity_type, source_entity_id, escalation_status)
  select 'compliance', 'income_followup_overdue', 'warning', 'resident_services_coordinator',
         array['resident_services_coordinator'], r.id, r.assigned_facility_id, r.llc_id, now(),
         'sync_income_followup_alerts', 'income_followup_'||r.id,
         'Income follow-up due — '||trim(coalesce(r.first_name,'')||' '||coalesce(r.last_name,'')),
         'Income packet submitted to payee; follow-up date '||r.income_followup_date::text||
           ' has passed. Check status with the payee and update the income setup.',
         '/residents/'||r.id||'?tab=billing',
         'resident', r.id::text, 'none'
  from public.resident r
  where r.income_setup_status = 'submitted_to_payee'
    and r.income_followup_date is not null
    and r.income_followup_date < (now() at time zone 'America/Los_Angeles')::date
    and not exists (select 1 from public.system_alert sa
                    where sa.context_key = 'income_followup_'||r.id
                      and sa.alert_domain = 'compliance' and sa.resolved_at is null);
  get diagnostics n = row_count; ins_count := n;

  return format('Income follow-up alerts — inserted %s, auto-resolved %s.', ins_count, res_count);
end; $function$
