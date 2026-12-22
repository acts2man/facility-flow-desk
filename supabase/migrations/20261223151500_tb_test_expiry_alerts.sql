-- TB test expiry reminders (resident Compliance tab -> TB Test card).
--
-- Same shape as the LIC 602 / 603 / 625 reminders: one open in-app system_alert per resident, addressed to the
-- resident_services_coordinator role, raised from the daily refresh_compliance_alerts() job (14:00 UTC), updated in
-- place as the date gets closer, and auto-resolved when the resident has a newer test, is no longer in the window,
-- or is no longer an active resident. Window: expired, or expiring within 30 days. Dates are Pacific.
--
-- PRIVACY: the alert text never says the result (pass / fail) and never mentions any health flag. It says only that
-- a TB test on file expires / expired on a date. system_alert is readable by every signed-in login, so nothing more
-- is written there. Only the latest test per resident counts (newest test_date, then entry time).
--
-- No task is created (LIC reminders are alert-only too). refresh_compliance_alerts() is replaced with the live text
-- byte for byte plus one guarded call, so a failure here undoes only the TB step and never the other reminders.
--
-- Only the daily job (pg_cron runs as postgres) calls sync_tb_test_alerts(); EXECUTE is revoked from everyone else.

create or replace function public.sync_tb_test_alerts()
 returns text
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_resolved int := 0; v_updated int := 0; v_inserted int := 0; n int;
begin
  drop table if exists pg_temp._tb_latest;
  create temp table _tb_latest on commit drop as
  select distinct on (t.resident_id)
         t.id::text as record_id, t.resident_id, t.expiration_date,
         (t.expiration_date - v_today) as days
    from public.tb_test_record t
   order by t.resident_id, t.test_date desc, t.created_at desc;

  -- Close alerts that no longer apply (newer test, outside the window, resident gone / inactive).
  update public.system_alert sa
     set resolved_at = now(), resolved_by = 'sync_tb_test_alerts',
         resolved_notes = 'Auto-resolved: TB test no longer within alert window', updated_at = now()
   where sa.alert_domain = 'compliance' and sa.resolved_at is null
     and sa.context_key like 'tb\_test\_expiry\_%'
     and not exists (
       select 1 from _tb_latest l
         join public.resident res on res.id::text = l.resident_id
              and coalesce(res.is_soft_deleted, false) = false
              and res.status not in ('deceased','discharged','voluntary_left','evicted','archived')
        where 'tb_test_expiry_' || l.resident_id = sa.context_key and l.days <= 30);
  get diagnostics n = row_count; v_resolved := n;

  -- Move the open alert to the current stage.
  update public.system_alert sa
     set alert_type = s.alert_type, severity = s.severity, title = s.title, description = s.description,
         source_entity_id = s.record_id, triggered_at = now(), updated_at = now()
    from (
      select l.record_id, 'tb_test_expiry_' || l.resident_id as ckey,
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
        from _tb_latest l
        join public.resident res on res.id::text = l.resident_id
             and coalesce(res.is_soft_deleted, false) = false
             and res.status not in ('deceased','discharged','voluntary_left','evicted','archived')
       where l.days <= 30) s
   where sa.context_key = s.ckey and sa.alert_domain = 'compliance' and sa.resolved_at is null;
  get diagnostics n = row_count; v_updated := n;

  -- Raise a new alert where none is open.
  insert into public.system_alert
    (alert_domain, alert_type, severity, assigned_role, notify_roles, resident_id, facility_id, llc_id,
     triggered_at, triggered_by_action, context_key, title, description, action_url,
     source_entity_type, source_entity_id, escalation_status)
  select 'compliance', s.alert_type, s.severity, 'resident_services_coordinator',
         array['resident_services_coordinator'], s.rid::uuid, s.fac, s.llc, now(),
         'sync_tb_test_alerts', s.ckey, s.title, s.description, '/residents/' || s.rid || '?tab=compliance',
         'tb_test_record', s.record_id, 'none'
    from (
      select l.record_id, l.resident_id as rid, res.assigned_facility_id as fac, res.llc_id as llc,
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
        from _tb_latest l
        join public.resident res on res.id::text = l.resident_id
             and coalesce(res.is_soft_deleted, false) = false
             and res.status not in ('deceased','discharged','voluntary_left','evicted','archived')
       where l.days <= 30) s
   where not exists (select 1 from public.system_alert x
                      where x.context_key = s.ckey and x.alert_domain = 'compliance' and x.resolved_at is null)
  on conflict (context_key) where resolved_at is null do nothing;
  get diagnostics n = row_count; v_inserted := n;

  return 'tb_test: resolved ' || v_resolved || ', updated ' || v_updated || ', created ' || v_inserted;
end;
$function$;

revoke execute on function public.sync_tb_test_alerts() from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.refresh_compliance_alerts()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare a text; b text; c text; d text; e text; f text; g text; h text; i text; j text;
begin
  a := public.generate_compliance_alerts();
  b := public.sync_compliance_system_alerts();
  c := public.sync_income_followup_alerts();
  d := public.sync_motivecare_prep_alerts();
  e := public.sync_revised_sba_alerts();
  f := public.sync_insurance_address_verify_alerts();
  g := public.sync_insurance_renewal_due_alerts();
  h := public.sync_ils_auth_expiry_alerts();
  begin
    i := public.sync_cpr_renewal_alerts();
  exception when others then
    i := 'cpr_renewal: FAILED ' || sqlerrm;
    begin
      perform public.cpr_renewal_job_failed_alert(sqlerrm);
    exception when others then
      i := i || ' (failure alert not written: ' || sqlerrm || ')';
    end;
  end;
  begin
    j := public.sync_tb_test_alerts();
  exception when others then
    j := 'tb_test: FAILED ' || sqlerrm;
  end;
  return a||'  ||  '||b||'  ||  '||c||'  ||  '||d||'  ||  '||e||'  ||  '||f||'  ||  '||g||'  ||  '||h||'  ||  '||i||'  ||  '||j;
end; $function$;
