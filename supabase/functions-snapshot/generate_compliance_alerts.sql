CREATE OR REPLACE FUNCTION public.generate_compliance_alerts()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare
  n602 int; n603 int; n625 int;
begin
  -- LIC 602
  insert into public.lic602_alert
    (record_id, resident_id, resident_name, expiration_date, alert_type, days_until_expiry, target_role, is_read, alert_date)
  select rec.id::text, rec.resident_id,
         trim(coalesce(res.first_name,'') || ' ' || coalesce(res.last_name,'')),
         rec.expiration_date, b.alert_type, b.days,
         'resident_services_coordinator', false, (now() at time zone 'America/Los_Angeles')::date
  from (
    select distinct on (resident_id) id, resident_id, expiration_date
    from public.lic602_record
    where expiration_date is not null
    order by resident_id, expiration_date desc
  ) rec
  left join public.resident res on res.id::text = rec.resident_id
  cross join lateral (
    select (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) as days,
      case
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) < 0  then 'expired'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 1  then 'expiring_1'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 3  then 'expiring_3'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 7  then 'expiring_7'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 15 then 'expiring_15'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 30 then 'expiring_30'
        else null end as alert_type
  ) b
  where b.alert_type is not null
  on conflict (record_id, alert_type) do nothing;
  get diagnostics n602 = row_count;

  -- LIC 603
  insert into public.lic603_alert
    (record_id, resident_id, resident_name, expiration_date, alert_type, days_until_expiry, target_role, is_read, alert_date)
  select rec.id::text, rec.resident_id,
         trim(coalesce(res.first_name,'') || ' ' || coalesce(res.last_name,'')),
         rec.expiration_date, b.alert_type, b.days,
         'resident_services_coordinator', false, (now() at time zone 'America/Los_Angeles')::date
  from (
    select distinct on (resident_id) id, resident_id, expiration_date
    from public.lic603_record
    where expiration_date is not null
    order by resident_id, expiration_date desc
  ) rec
  left join public.resident res on res.id::text = rec.resident_id
  cross join lateral (
    select (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) as days,
      case
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) < 0  then 'expired'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 1  then 'expiring_1'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 3  then 'expiring_3'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 7  then 'expiring_7'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 15 then 'expiring_15'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 30 then 'expiring_30'
        else null end as alert_type
  ) b
  where b.alert_type is not null
  on conflict (record_id, alert_type) do nothing;
  get diagnostics n603 = row_count;

  -- LIC 625
  insert into public.lic625_alert
    (record_id, resident_id, resident_name, expiration_date, alert_type, days_until_expiry, target_role, is_read, alert_date)
  select rec.id::text, rec.resident_id,
         trim(coalesce(res.first_name,'') || ' ' || coalesce(res.last_name,'')),
         rec.expiration_date, b.alert_type, b.days,
         'resident_services_coordinator', false, (now() at time zone 'America/Los_Angeles')::date
  from (
    select distinct on (resident_id) id, resident_id, expiration_date
    from public.lic625_record
    where expiration_date is not null
    order by resident_id, expiration_date desc
  ) rec
  left join public.resident res on res.id::text = rec.resident_id
  cross join lateral (
    select (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) as days,
      case
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) < 0  then 'expired'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 1  then 'expiring_1'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 3  then 'expiring_3'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 7  then 'expiring_7'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 15 then 'expiring_15'
        when (rec.expiration_date - (now() at time zone 'America/Los_Angeles')::date) <= 30 then 'expiring_30'
        else null end as alert_type
  ) b
  where b.alert_type is not null
  on conflict (record_id, alert_type) do nothing;
  get diagnostics n625 = row_count;

  return format('Compliance alerts generated — 602: %s, 603: %s, 625: %s new rows.', n602, n603, n625);
end;
$function$
