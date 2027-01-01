-- FYI notices to Resident Services and Placement on every discharge.
--
-- Owner request (2026-12-31): when a resident is discharged (by an overseer or
-- by the office), Resident Services and Placement each get an FYI notice. They
-- are notices, not tasks. Placement's notice also carries the current vacancy
-- count after this bed is freed: at the home, and in total across all homes.
--
-- Rules:
--   * Fires on the same status change as trg_discharge_billing_review: status
--     moves INTO discharged / deceased from anything else.
--   * Recipients by ROLE, never by name: every active login whose PRIMARY
--     functional role is resident_services_coordinator (RSC notice) or
--     placement_agent (Placement notice). Only when a role has no active
--     primary holder does the notice go to the active logins holding it as a
--     backup (additional_roles), so nobody gets it twice and nobody is missed.
--   * One in-app alert per person (assigned_to_user_id), promotable = false,
--     no task, no email. context_key is unique per resident, discharge date,
--     notice and person, so a re-fire writes nothing.
--   * The alert carries NO resident_id: discharge_resident() resolves every open
--     alert carrying the resident's id as its last step, which would close the
--     FYI the moment it was written. The resident is linked through
--     source_entity_type / source_entity_id and the action link instead.
--   * Text: name, home, date and reason type only. No dollar amount, no health
--     detail, no note text.
--   * Vacancy rule = the Vacancy Tracker's (src/lib/bookableOpenings.js): bed
--     status 'vacant', room status 'active', room_type set and not caregiver /
--     office, home facility_type 'main'. The home is the resident's latest
--     assignment -> bed -> room -> facility (never resident.assigned_facility_id).
--     When the office sets the status by hand without freeing the bed, the count
--     is what the beds say at that moment, which the notice states plainly.
--   * Escape hatch: app.suppress_discharge_task (the same one the billing task
--     honours) skips it for bulk imports.
--   * A fault here never stops a discharge: the body is wrapped and only raises
--     a WARNING.

set local lock_timeout = '3s';

create or replace function public.discharge_fyi_recipients(p_role text)
 returns table (user_id uuid)
 language sql
 stable
 security definer
 set search_path = public, pg_temp
as $fn$
  with primary_holders as (
    select distinct up.id
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and public.normalize_role(fa.assigned_role) = p_role
  ), backup_holders as (
    select distinct up.id
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles, '[]'::jsonb)) ar
                    where public.normalize_role(ar) = p_role)
  )
  select id from primary_holders
  union
  select id from backup_holders where not exists (select 1 from primary_holders);
$fn$;

revoke all on function public.discharge_fyi_recipients(text) from public, anon, authenticated;
grant execute on function public.discharge_fyi_recipients(text) to service_role;

comment on function public.discharge_fyi_recipients(text) is
  'Discharge FYI recipients for a role: active primary holders, else active backup holders. Internal.';

create or replace function public.discharge_fyi_notify()
 returns trigger
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $fn$
declare
  v_date      date := coalesce(new.discharge_date, (now() at time zone 'America/Los_Angeles')::date);
  v_name      text := trim(coalesce(new.first_name, '') || ' ' || coalesce(new.last_name, ''));
  v_fac_id    uuid;
  v_fac_label text;
  v_fac_main  boolean := false;
  v_home_vac  integer := 0;
  v_total_vac integer := 0;
  v_reason    text;
  v_status    text := case when new.status = 'deceased' then 'passed away' else 'was discharged' end;
  v_base      text;
  r           record;
begin
  if lower(coalesce(current_setting('app.suppress_discharge_task', true), '')) in ('on','1','true','yes') then
    return null;
  end if;

  begin
    -- Home from the latest assignment (Assignment -> Bed -> Room -> Facility).
    select f.id,
           case when nullif(trim(coalesce(f.home_number::text, '')), '') is not null
                then '#' || trim(f.home_number::text) || ' ' || regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '')
                else coalesce(f.name, 'their home') end,
           f.facility_type = 'main'
      into v_fac_id, v_fac_label, v_fac_main
      from public.assignment a
      join public.bed b on b.id = a.bed_id
      join public.room rm on rm.id = b.room_id
      join public.facility f on f.id = rm.facility_id
     where a.resident_id = new.id
     order by a.start_date desc nulls last, a.created_at desc nulls last
     limit 1;

    select count(*) filter (where rm.facility_id = v_fac_id), count(*)
      into v_home_vac, v_total_vac
      from public.bed b
      join public.room rm on rm.id = b.room_id
      join public.facility f on f.id = rm.facility_id
     where f.facility_type = 'main'
       and b.status = 'vacant'
       and rm.status = 'active'
       and nullif(trim(rm.room_type), '') is not null
       and rm.room_type not in ('caregiver', 'office');

    v_reason := initcap(replace(coalesce(nullif(trim(new.discharge_type), ''), 'not given'), '_', ' '));

    v_base := format('%s %s from %s on %s. Reason: %s.',
                     coalesce(nullif(v_name, ''), 'A resident'), v_status,
                     coalesce(v_fac_label, 'their home'), to_char(v_date, 'Mon FMDD, YYYY'), v_reason);

    -- Resident Services FYI.
    for r in select user_id from public.discharge_fyi_recipients('resident_services_coordinator') loop
      insert into public.system_alert (
        alert_type, alert_domain, severity, assigned_to_user_id,
        title, description, action_url, context_key,
        source_entity_type, source_entity_id, triggered_by_action, escalation_status,
        facility_id, promotable)
      select 'resident_discharged_fyi', 'compliance', 'info', r.user_id::text,
             'FYI: ' || coalesce(nullif(v_name, ''), 'A resident') || ' ' || v_status,
             v_base || ' For your information; nothing to do here.',
             '/residents/' || new.id::text,
             'discharge_fyi:rsc:' || new.id::text || ':' || v_date::text || ':' || r.user_id::text,
             'resident', new.id, 'discharge_fyi', 'none',
             v_fac_id, false
       where not exists (select 1 from public.system_alert a
                          where a.context_key = 'discharge_fyi:rsc:' || new.id::text || ':' || v_date::text || ':' || r.user_id::text);
    end loop;

    -- Placement FYI, with the vacancy count.
    for r in select user_id from public.discharge_fyi_recipients('placement_agent') loop
      insert into public.system_alert (
        alert_type, alert_domain, severity, assigned_to_user_id,
        title, description, action_url, context_key,
        source_entity_type, source_entity_id, triggered_by_action, escalation_status,
        facility_id, promotable)
      select 'resident_discharged_fyi', 'placement', 'info', r.user_id::text,
             'FYI: ' || coalesce(nullif(v_name, ''), 'A resident') || ' ' || v_status
               || case when v_fac_main then ' - ' || v_home_vac || ' open at ' || coalesce(v_fac_label, 'the home') else '' end,
             v_base
               || case when v_fac_main
                       then format(' Open beds now: %s at %s, %s across all homes.', v_home_vac, v_fac_label, v_total_vac)
                       else format(' Open beds now: %s across all homes.', v_total_vac) end
               || ' For your information; nothing to do here.',
             '/vacancy-tracker',
             'discharge_fyi:placement:' || new.id::text || ':' || v_date::text || ':' || r.user_id::text,
             'resident', new.id, 'discharge_fyi', 'none',
             v_fac_id, false
       where not exists (select 1 from public.system_alert a
                          where a.context_key = 'discharge_fyi:placement:' || new.id::text || ':' || v_date::text || ':' || r.user_id::text);
    end loop;
  exception when others then
    raise warning 'discharge_fyi_notify failed for resident %: %', new.id, sqlerrm;
  end;

  return null;
end;
$fn$;

revoke all on function public.discharge_fyi_notify() from public, anon, authenticated;

comment on function public.discharge_fyi_notify() is
  'FYI alerts to Resident Services and Placement when a resident is discharged or passes away. Notices only; never blocks the discharge.';

drop trigger if exists trg_discharge_fyi_notify on public.resident;
create trigger trg_discharge_fyi_notify
  after update on public.resident
  for each row
  when (old.status is distinct from new.status
        and new.status = any (array['discharged', 'deceased'])
        and coalesce(old.status, '') <> all (array['discharged', 'deceased']))
  execute function public.discharge_fyi_notify();
