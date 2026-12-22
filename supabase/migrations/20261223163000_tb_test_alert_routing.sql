-- TB test expiry alerts: route to the home's Administrator Overseer, fall back to the RSC department, and escalate
-- to the Team Leads when still open a week later. Replaces sync_tb_test_alerts() (migration 20261223151500).
--
--   * Window unchanged: latest TB test expired, or expiring within 30 days (Pacific dates).
--   * WHO: the one active Administrator Overseer of the resident's home (home = ACTIVE Assignment -> Bed -> Room -> Facility,
--     resolved by the existing appointment_task_home() / appointment_task_overseer(), so "no overseer" or "two overseers" both
--     fall back). No overseer: the resident_services_coordinator role, as before. Routing is refreshed on every run.
--   * ESCALATION: when the reminder has been open 7 days (or more) a second alert, type tb_test_escalated, goes to the
--     compliance_manager role (Team Leads). It resolves itself with the reminder (newer test, resident gone, out of window).
--   * Text never says the result or any flag. Alert only (no task, no email), like the LIC reminders.
-- Only the daily job (postgres) calls it; EXECUTE stays revoked from everyone else.

create or replace function public.sync_tb_test_alerts()
 returns text
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  c_escalate_after constant interval := interval '7 days';
  v_resolved int := 0; v_updated int := 0; v_inserted int := 0; v_esc int := 0; v_esc_closed int := 0; n int;
begin
  drop table if exists pg_temp._tb_latest;
  create temp table _tb_latest on commit drop as
  select x.*, y.overseer
    from (
      select distinct on (t.resident_id)
             t.id::text as record_id, t.resident_id, t.expiration_date,
             (t.expiration_date - v_today) as days
        from public.tb_test_record t
       order by t.resident_id, t.test_date desc, t.created_at desc) x
    join public.resident res on res.id::text = x.resident_id
         and coalesce(res.is_soft_deleted, false) = false
         and res.status not in ('deceased','discharged','voluntary_left','evicted','archived')
    cross join lateral (
      select public.appointment_task_overseer(public.appointment_task_home(res.id)) as overseer) y
   where x.days <= 30;

  -- Reminders that no longer apply.
  update public.system_alert sa
     set resolved_at = now(), resolved_by = 'sync_tb_test_alerts',
         resolved_notes = 'Auto-resolved: TB test no longer within alert window', updated_at = now()
   where sa.alert_domain = 'compliance' and sa.resolved_at is null
     and sa.context_key like 'tb\_test\_expiry\_%'
     and not exists (select 1 from _tb_latest l where 'tb_test_expiry_' || l.resident_id = sa.context_key);
  get diagnostics n = row_count; v_resolved := n;

  -- Escalations whose reminder is gone.
  update public.system_alert sa
     set resolved_at = now(), resolved_by = 'sync_tb_test_alerts',
         resolved_notes = 'Auto-resolved: TB test reminder closed', updated_at = now()
   where sa.alert_domain = 'compliance' and sa.resolved_at is null
     and sa.context_key like 'tb\_test\_escalated\_%'
     and not exists (select 1 from public.system_alert p
                      where p.context_key = 'tb_test_expiry_' || substr(sa.context_key, length('tb_test_escalated_') + 1)
                        and p.alert_domain = 'compliance' and p.resolved_at is null);
  get diagnostics n = row_count; v_esc_closed := n;

  -- Current stage and current routing of the open reminder.
  update public.system_alert sa
     set alert_type = s.alert_type, severity = s.severity, title = s.title, description = s.description,
         source_entity_id = s.record_id,
         assigned_to_user_id = s.overseer::text,
         assigned_role = case when s.overseer is null then 'resident_services_coordinator' end,
         notify_roles = case when s.overseer is null then array['resident_services_coordinator'] else '{}'::text[] end,
         triggered_at = now(), updated_at = now()
    from (
      select l.record_id, l.overseer, 'tb_test_expiry_' || l.resident_id as ckey,
             case when l.days < 0 then 'tb_test_expired' when l.days <= 1 then 'tb_test_expiring_1'
                  when l.days <= 3 then 'tb_test_expiring_3' when l.days <= 7 then 'tb_test_expiring_7'
                  when l.days <= 15 then 'tb_test_expiring_15' else 'tb_test_expiring_30' end as alert_type,
             case when l.days <= 3 then 'critical' when l.days <= 15 then 'warning' else 'info' end as severity,
             'TB test ' || case when l.days < 0 then 'EXPIRED' else 'expiring' end || ' — '
               || trim(coalesce(res.first_name,'') || ' ' || coalesce(res.last_name,'')) as title,
             case when l.days < 0 then 'The TB test on file expired on ' || to_char(l.expiration_date, 'FMMon FMDD, YYYY')
                                       || '. Get a new TB test and enter it on the Compliance tab.'
                  else 'The TB test on file expires on ' || to_char(l.expiration_date, 'FMMon FMDD, YYYY')
                       || ' (' || l.days || case when l.days = 1 then ' day' else ' days' end
                       || '). Get a new TB test and enter it on the Compliance tab.' end as description
        from _tb_latest l join public.resident res on res.id::text = l.resident_id) s
   where sa.context_key = s.ckey and sa.alert_domain = 'compliance' and sa.resolved_at is null;
  get diagnostics n = row_count; v_updated := n;

  -- New reminder where none is open.
  insert into public.system_alert
    (alert_domain, alert_type, severity, assigned_role, notify_roles, assigned_to_user_id, resident_id, facility_id, llc_id,
     triggered_at, triggered_by_action, context_key, title, description, action_url,
     source_entity_type, source_entity_id, escalation_status)
  select 'compliance', s.alert_type, s.severity,
         case when s.overseer is null then 'resident_services_coordinator' end,
         case when s.overseer is null then array['resident_services_coordinator'] else '{}'::text[] end,
         s.overseer::text, s.rid::uuid, s.fac, s.llc, now(),
         'sync_tb_test_alerts', s.ckey, s.title, s.description, '/residents/' || s.rid || '?tab=compliance',
         'tb_test_record', s.record_id, 'none'
    from (
      select l.record_id, l.resident_id as rid, l.overseer, res.assigned_facility_id as fac, res.llc_id as llc,
             'tb_test_expiry_' || l.resident_id as ckey,
             case when l.days < 0 then 'tb_test_expired' when l.days <= 1 then 'tb_test_expiring_1'
                  when l.days <= 3 then 'tb_test_expiring_3' when l.days <= 7 then 'tb_test_expiring_7'
                  when l.days <= 15 then 'tb_test_expiring_15' else 'tb_test_expiring_30' end as alert_type,
             case when l.days <= 3 then 'critical' when l.days <= 15 then 'warning' else 'info' end as severity,
             'TB test ' || case when l.days < 0 then 'EXPIRED' else 'expiring' end || ' — '
               || trim(coalesce(res.first_name,'') || ' ' || coalesce(res.last_name,'')) as title,
             case when l.days < 0 then 'The TB test on file expired on ' || to_char(l.expiration_date, 'FMMon FMDD, YYYY')
                                       || '. Get a new TB test and enter it on the Compliance tab.'
                  else 'The TB test on file expires on ' || to_char(l.expiration_date, 'FMMon FMDD, YYYY')
                       || ' (' || l.days || case when l.days = 1 then ' day' else ' days' end
                       || '). Get a new TB test and enter it on the Compliance tab.' end as description
        from _tb_latest l join public.resident res on res.id::text = l.resident_id) s
   where not exists (select 1 from public.system_alert x
                      where x.context_key = s.ckey and x.alert_domain = 'compliance' and x.resolved_at is null)
  on conflict (context_key) where resolved_at is null do nothing;
  get diagnostics n = row_count; v_inserted := n;

  -- Escalate to the Team Leads when the reminder has stayed open for a week.
  insert into public.system_alert
    (alert_domain, alert_type, severity, assigned_role, notify_roles, resident_id, facility_id, llc_id,
     triggered_at, triggered_by_action, context_key, title, description, action_url,
     source_entity_type, source_entity_id, escalation_status)
  select 'compliance', 'tb_test_escalated', case when l.days <= 7 then 'critical' else 'warning' end,
         'compliance_manager', array['compliance_manager'], sa.resident_id, sa.facility_id, sa.llc_id, now(),
         'sync_tb_test_alerts', 'tb_test_escalated_' || l.resident_id,
         'TB test not renewed — ' || trim(coalesce(res.first_name,'') || ' ' || coalesce(res.last_name,'')),
         'The TB test reminder for this resident has been open for over a week. The TB test on file '
           || case when l.days < 0 then 'expired on ' else 'expires on ' end
           || to_char(l.expiration_date, 'FMMon FMDD, YYYY')
           || '. Follow up so a new TB test is entered on the Compliance tab.',
         '/residents/' || l.resident_id || '?tab=compliance', 'tb_test_record', l.record_id, 'none'
    from _tb_latest l
    join public.resident res on res.id::text = l.resident_id
    join public.system_alert sa on sa.context_key = 'tb_test_expiry_' || l.resident_id
         and sa.alert_domain = 'compliance' and sa.resolved_at is null
   where sa.created_at <= now() - c_escalate_after
     and not exists (select 1 from public.system_alert x
                      where x.context_key = 'tb_test_escalated_' || l.resident_id
                        and x.alert_domain = 'compliance' and x.resolved_at is null)
  on conflict (context_key) where resolved_at is null do nothing;
  get diagnostics n = row_count; v_esc := n;

  return 'tb_test: resolved ' || v_resolved || ', updated ' || v_updated || ', created ' || v_inserted
      || ', escalated ' || v_esc || ', escalations closed ' || v_esc_closed;
end;
$function$;

revoke execute on function public.sync_tb_test_alerts() from public, anon, authenticated;
