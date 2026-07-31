CREATE OR REPLACE FUNCTION public.sync_compliance_system_alerts()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare res_count int := 0; upd_count int := 0; ins_count int := 0; n int;
begin
  -------------------------------- LIC 602 --------------------------------
  update public.system_alert sa
  set resolved_at = now(), resolved_by = 'sync_compliance_system_alerts',
      resolved_notes = 'Auto-resolved: latest LIC 602 no longer within alert window', updated_at = now()
  where sa.alert_domain = 'compliance' and sa.resolved_at is null and sa.context_key like 'lic602\_expiry\_%'
    and not exists (select 1 from (select distinct on (resident_id) resident_id, expiration_date
                                   from public.lic602_record where expiration_date is not null
                                   order by resident_id, expiration_date desc) l
                    where 'lic602_expiry_'||l.resident_id = sa.context_key
                      and (l.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 30);
  get diagnostics n = row_count; res_count := res_count + n;

  update public.system_alert sa
  set alert_type = s.alert_type, severity = s.severity, title = s.title, description = s.description,
      resident_id = s.rid::uuid, source_entity_type = 'lic602_record', source_entity_id = s.record_id,
      triggered_at = now(), updated_at = now()
  from (select rec.id::text record_id, rec.resident_id rid,
               'lic602_expiry_'||rec.resident_id ckey, d.days,
               case when d.days<0 then 'expired' when d.days<=1 then 'expiring_1' when d.days<=3 then 'expiring_3'
                    when d.days<=7 then 'expiring_7' when d.days<=15 then 'expiring_15' else 'expiring_30' end alert_type,
               case when d.days<=3 then 'critical' when d.days<=15 then 'warning' else 'info' end severity,
               'LIC 602 '||case when d.days<0 then 'EXPIRED' else 'expiring' end||' — '||
                 trim(coalesce(res.first_name,'')||' '||coalesce(res.last_name,'')) title,
               case when d.days<0 then 'LIC 602 expired (was due '||rec.expiration_date::text||'). Renew immediately.'
                    else 'LIC 602 expires '||rec.expiration_date::text||' ('||d.days::text||' days). Renew before the due date.' end description
        from (select distinct on (resident_id) id, resident_id, expiration_date from public.lic602_record
              where expiration_date is not null order by resident_id, expiration_date desc) rec
        join public.resident res on res.id::text = rec.resident_id
        cross join lateral (select (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) days) d
        where d.days <= 30) s
  where sa.context_key = s.ckey and sa.alert_domain='compliance' and sa.resolved_at is null;
  get diagnostics n = row_count; upd_count := upd_count + n;

  insert into public.system_alert
    (alert_domain, alert_type, severity, assigned_role, notify_roles, resident_id, facility_id, llc_id,
     triggered_at, triggered_by_action, context_key, title, description, action_url,
     source_entity_type, source_entity_id, escalation_status)
  select 'compliance', s.alert_type, s.severity, 'resident_services_coordinator',
         array['resident_services_coordinator'], s.rid::uuid, s.fac, s.llc, now(),
         'sync_compliance_system_alerts', s.ckey, s.title, s.description, '/residents/'||s.rid,
         'lic602_record', s.record_id, 'none'
  from (select rec.id::text record_id, rec.resident_id rid, res.assigned_facility_id fac, res.llc_id llc,
               'lic602_expiry_'||rec.resident_id ckey, d.days,
               case when d.days<0 then 'expired' when d.days<=1 then 'expiring_1' when d.days<=3 then 'expiring_3'
                    when d.days<=7 then 'expiring_7' when d.days<=15 then 'expiring_15' else 'expiring_30' end alert_type,
               case when d.days<=3 then 'critical' when d.days<=15 then 'warning' else 'info' end severity,
               'LIC 602 '||case when d.days<0 then 'EXPIRED' else 'expiring' end||' — '||
                 trim(coalesce(res.first_name,'')||' '||coalesce(res.last_name,'')) title,
               case when d.days<0 then 'LIC 602 expired (was due '||rec.expiration_date::text||'). Renew immediately.'
                    else 'LIC 602 expires '||rec.expiration_date::text||' ('||d.days::text||' days). Renew before the due date.' end description
        from (select distinct on (resident_id) id, resident_id, expiration_date from public.lic602_record
              where expiration_date is not null order by resident_id, expiration_date desc) rec
        join public.resident res on res.id::text = rec.resident_id
        cross join lateral (select (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) days) d
        where d.days <= 30) s
  where not exists (select 1 from public.system_alert sa
                    where sa.context_key = s.ckey and sa.alert_domain='compliance' and sa.resolved_at is null);
  get diagnostics n = row_count; ins_count := ins_count + n;

  -------------------------------- LIC 603 --------------------------------
  update public.system_alert sa
  set resolved_at = now(), resolved_by = 'sync_compliance_system_alerts',
      resolved_notes = 'Auto-resolved: latest LIC 603 no longer within alert window', updated_at = now()
  where sa.alert_domain = 'compliance' and sa.resolved_at is null and sa.context_key like 'lic603\_expiry\_%'
    and not exists (select 1 from (select distinct on (resident_id) resident_id, expiration_date
                                   from public.lic603_record where expiration_date is not null
                                   order by resident_id, expiration_date desc) l
                    where 'lic603_expiry_'||l.resident_id = sa.context_key
                      and (l.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 30);
  get diagnostics n = row_count; res_count := res_count + n;

  update public.system_alert sa
  set alert_type = s.alert_type, severity = s.severity, title = s.title, description = s.description,
      resident_id = s.rid::uuid, source_entity_type = 'lic603_record', source_entity_id = s.record_id,
      triggered_at = now(), updated_at = now()
  from (select rec.id::text record_id, rec.resident_id rid,
               'lic603_expiry_'||rec.resident_id ckey, d.days,
               case when d.days<0 then 'expired' when d.days<=1 then 'expiring_1' when d.days<=3 then 'expiring_3'
                    when d.days<=7 then 'expiring_7' when d.days<=15 then 'expiring_15' else 'expiring_30' end alert_type,
               case when d.days<=3 then 'critical' when d.days<=15 then 'warning' else 'info' end severity,
               'LIC 603 '||case when d.days<0 then 'EXPIRED' else 'expiring' end||' — '||
                 trim(coalesce(res.first_name,'')||' '||coalesce(res.last_name,'')) title,
               case when d.days<0 then 'LIC 603 expired (was due '||rec.expiration_date::text||'). Renew immediately.'
                    else 'LIC 603 expires '||rec.expiration_date::text||' ('||d.days::text||' days). Renew before the due date.' end description
        from (select distinct on (resident_id) id, resident_id, expiration_date from public.lic603_record
              where expiration_date is not null order by resident_id, expiration_date desc) rec
        join public.resident res on res.id::text = rec.resident_id
        cross join lateral (select (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) days) d
        where d.days <= 30) s
  where sa.context_key = s.ckey and sa.alert_domain='compliance' and sa.resolved_at is null;
  get diagnostics n = row_count; upd_count := upd_count + n;

  insert into public.system_alert
    (alert_domain, alert_type, severity, assigned_role, notify_roles, resident_id, facility_id, llc_id,
     triggered_at, triggered_by_action, context_key, title, description, action_url,
     source_entity_type, source_entity_id, escalation_status)
  select 'compliance', s.alert_type, s.severity, 'resident_services_coordinator',
         array['resident_services_coordinator'], s.rid::uuid, s.fac, s.llc, now(),
         'sync_compliance_system_alerts', s.ckey, s.title, s.description, '/residents/'||s.rid,
         'lic603_record', s.record_id, 'none'
  from (select rec.id::text record_id, rec.resident_id rid, res.assigned_facility_id fac, res.llc_id llc,
               'lic603_expiry_'||rec.resident_id ckey, d.days,
               case when d.days<0 then 'expired' when d.days<=1 then 'expiring_1' when d.days<=3 then 'expiring_3'
                    when d.days<=7 then 'expiring_7' when d.days<=15 then 'expiring_15' else 'expiring_30' end alert_type,
               case when d.days<=3 then 'critical' when d.days<=15 then 'warning' else 'info' end severity,
               'LIC 603 '||case when d.days<0 then 'EXPIRED' else 'expiring' end||' — '||
                 trim(coalesce(res.first_name,'')||' '||coalesce(res.last_name,'')) title,
               case when d.days<0 then 'LIC 603 expired (was due '||rec.expiration_date::text||'). Renew immediately.'
                    else 'LIC 603 expires '||rec.expiration_date::text||' ('||d.days::text||' days). Renew before the due date.' end description
        from (select distinct on (resident_id) id, resident_id, expiration_date from public.lic603_record
              where expiration_date is not null order by resident_id, expiration_date desc) rec
        join public.resident res on res.id::text = rec.resident_id
        cross join lateral (select (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) days) d
        where d.days <= 30) s
  where not exists (select 1 from public.system_alert sa
                    where sa.context_key = s.ckey and sa.alert_domain='compliance' and sa.resolved_at is null);
  get diagnostics n = row_count; ins_count := ins_count + n;

  -------------------------------- LIC 625 --------------------------------
  update public.system_alert sa
  set resolved_at = now(), resolved_by = 'sync_compliance_system_alerts',
      resolved_notes = 'Auto-resolved: latest LIC 625 no longer within alert window', updated_at = now()
  where sa.alert_domain = 'compliance' and sa.resolved_at is null and sa.context_key like 'lic625\_expiry\_%'
    and not exists (select 1 from (select distinct on (resident_id) resident_id, expiration_date
                                   from public.lic625_record where expiration_date is not null
                                   order by resident_id, expiration_date desc) l
                    where 'lic625_expiry_'||l.resident_id = sa.context_key
                      and (l.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 30);
  get diagnostics n = row_count; res_count := res_count + n;

  update public.system_alert sa
  set alert_type = s.alert_type, severity = s.severity, title = s.title, description = s.description,
      resident_id = s.rid::uuid, source_entity_type = 'lic625_record', source_entity_id = s.record_id,
      triggered_at = now(), updated_at = now()
  from (select rec.id::text record_id, rec.resident_id rid,
               'lic625_expiry_'||rec.resident_id ckey, d.days,
               case when d.days<0 then 'expired' when d.days<=1 then 'expiring_1' when d.days<=3 then 'expiring_3'
                    when d.days<=7 then 'expiring_7' when d.days<=15 then 'expiring_15' else 'expiring_30' end alert_type,
               case when d.days<=3 then 'critical' when d.days<=15 then 'warning' else 'info' end severity,
               'LIC 625 '||case when d.days<0 then 'EXPIRED' else 'expiring' end||' — '||
                 trim(coalesce(res.first_name,'')||' '||coalesce(res.last_name,'')) title,
               case when d.days<0 then 'LIC 625 expired (was due '||rec.expiration_date::text||'). Renew immediately.'
                    else 'LIC 625 expires '||rec.expiration_date::text||' ('||d.days::text||' days). Renew before the due date.' end description
        from (select distinct on (resident_id) id, resident_id, expiration_date from public.lic625_record
              where expiration_date is not null order by resident_id, expiration_date desc) rec
        join public.resident res on res.id::text = rec.resident_id
        cross join lateral (select (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) days) d
        where d.days <= 30) s
  where sa.context_key = s.ckey and sa.alert_domain='compliance' and sa.resolved_at is null;
  get diagnostics n = row_count; upd_count := upd_count + n;

  insert into public.system_alert
    (alert_domain, alert_type, severity, assigned_role, notify_roles, resident_id, facility_id, llc_id,
     triggered_at, triggered_by_action, context_key, title, description, action_url,
     source_entity_type, source_entity_id, escalation_status)
  select 'compliance', s.alert_type, s.severity, 'resident_services_coordinator',
         array['resident_services_coordinator'], s.rid::uuid, s.fac, s.llc, now(),
         'sync_compliance_system_alerts', s.ckey, s.title, s.description, '/residents/'||s.rid,
         'lic625_record', s.record_id, 'none'
  from (select rec.id::text record_id, rec.resident_id rid, res.assigned_facility_id fac, res.llc_id llc,
               'lic625_expiry_'||rec.resident_id ckey, d.days,
               case when d.days<0 then 'expired' when d.days<=1 then 'expiring_1' when d.days<=3 then 'expiring_3'
                    when d.days<=7 then 'expiring_7' when d.days<=15 then 'expiring_15' else 'expiring_30' end alert_type,
               case when d.days<=3 then 'critical' when d.days<=15 then 'warning' else 'info' end severity,
               'LIC 625 '||case when d.days<0 then 'EXPIRED' else 'expiring' end||' — '||
                 trim(coalesce(res.first_name,'')||' '||coalesce(res.last_name,'')) title,
               case when d.days<0 then 'LIC 625 expired (was due '||rec.expiration_date::text||'). Renew immediately.'
                    else 'LIC 625 expires '||rec.expiration_date::text||' ('||d.days::text||' days). Renew before the due date.' end description
        from (select distinct on (resident_id) id, resident_id, expiration_date from public.lic625_record
              where expiration_date is not null order by resident_id, expiration_date desc) rec
        join public.resident res on res.id::text = rec.resident_id
        cross join lateral (select (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) days) d
        where d.days <= 30) s
  where not exists (select 1 from public.system_alert sa
                    where sa.context_key = s.ckey and sa.alert_domain='compliance' and sa.resolved_at is null);
  get diagnostics n = row_count; ins_count := ins_count + n;

  return format('Compliance SystemAlerts — inserted %s, escalated %s, auto-resolved %s.', ins_count, upd_count, res_count);
end;
$function$
