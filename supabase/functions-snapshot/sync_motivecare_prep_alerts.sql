CREATE OR REPLACE FUNCTION public.sync_motivecare_prep_alerts()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare res_count int := 0; ins_count int := 0; n int;
        lead_days int := 10;   -- days before an appointment to remind the RSC; change the number to adjust
begin
  -- auto-resolve prep alerts no longer needed: appointment past/rescheduled, OR transport booked + PCS handled
  with due as (
    select 'motivecare_prep_'||sub.id||'_'||sub.appt_date_text as ck
    from (
      select r.id,
             (case when r.pcp_status='cheema'   then nullif(trim(r.cheema_appt_date::text),'')
                   when r.pcp_status='existing' then nullif(trim(r.pcp_appointment_date::text),'')
                   else null end) as appt_date_text
      from public.resident r
    ) sub
    where sub.appt_date_text is not null
      and sub.appt_date_text::date >= (now() at time zone 'America/Los_Angeles')::date
      and sub.appt_date_text::date <= (now() at time zone 'America/Los_Angeles')::date + lead_days
      and not exists (
        select 1 from public.resident_transportation rt
        where rt.resident_id = sub.id
          and rt.appointment_date = sub.appt_date_text::date
          and coalesce(rt.status,'') <> 'cancelled'
          and (coalesce(rt.pcs_required, false) = false or coalesce(rt.pcs_submitted, false) = true)
      )
  )
  update public.system_alert sa
  set resolved_at = now(), resolved_by = 'sync_motivecare_prep_alerts',
      resolved_notes = 'Auto-resolved: appointment passed/rescheduled or transport booked + PCS handled', updated_at = now()
  where sa.alert_domain = 'compliance' and sa.resolved_at is null
    and sa.context_key like 'motivecare\_prep\_%'
    and not exists (select 1 from due d where d.ck = sa.context_key);
  get diagnostics n = row_count; res_count := n;

  -- insert a prep alert for each in-window appointment that still needs prep and has no open one
  with due as (
    select sub.id, sub.first_name, sub.last_name, sub.assigned_facility_id, sub.llc_id, sub.appt_date_text,
           'motivecare_prep_'||sub.id||'_'||sub.appt_date_text as ck
    from (
      select r.id, r.first_name, r.last_name, r.assigned_facility_id, r.llc_id,
             (case when r.pcp_status='cheema'   then nullif(trim(r.cheema_appt_date::text),'')
                   when r.pcp_status='existing' then nullif(trim(r.pcp_appointment_date::text),'')
                   else null end) as appt_date_text
      from public.resident r
    ) sub
    where sub.appt_date_text is not null
      and sub.appt_date_text::date >= (now() at time zone 'America/Los_Angeles')::date
      and sub.appt_date_text::date <= (now() at time zone 'America/Los_Angeles')::date + lead_days
      and not exists (
        select 1 from public.resident_transportation rt
        where rt.resident_id = sub.id
          and rt.appointment_date = sub.appt_date_text::date
          and coalesce(rt.status,'') <> 'cancelled'
          and (coalesce(rt.pcs_required, false) = false or coalesce(rt.pcs_submitted, false) = true)
      )
  )
  insert into public.system_alert
    (alert_domain, alert_type, severity, assigned_role, notify_roles, resident_id, facility_id, llc_id,
     triggered_at, triggered_by_action, context_key, title, description, action_url,
     source_entity_type, source_entity_id, escalation_status)
  select 'compliance', 'motivecare_prep_due', 'warning', 'resident_services_coordinator',
         array['resident_services_coordinator','home_admin'], d.id, d.assigned_facility_id, d.llc_id, now(),
         'sync_motivecare_prep_alerts', d.ck,
         'Appointment prep — '||trim(coalesce(d.first_name,'')||' '||coalesce(d.last_name,'')),
         'Appointment on '||d.appt_date_text||' ('||(d.appt_date_text::date - (now() at time zone 'America/Los_Angeles')::date)||
           ' days out). Confirm the MotiveCare ZIP is on record, submit PCS docs, and book transport (6-day lead).',
         '/residents/'||d.id||'?tab=transportation',
         'resident', d.id::text, 'none'
  from due d
  where not exists (select 1 from public.system_alert sa
                    where sa.context_key = d.ck
                      and sa.alert_domain = 'compliance' and sa.resolved_at is null);
  get diagnostics n = row_count; ins_count := n;

  return format('MotiveCare prep alerts — inserted %s, auto-resolved %s.', ins_count, res_count);
end; $function$
