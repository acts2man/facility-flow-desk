-- Resident Services gets a "resident moved out" TASK on every discharge, instead of the FYI notice.
--
-- Owner rule (2026-12-31): "RSC gets just a notification task that resident moved out and to mark it completed".
-- discharge_fyi_notify() (20270103194300) wrote an in-app FYI alert for RSC; this replaces that block with one
-- task per RSC recipient, so they get the task and not both. Everything else in the function is unchanged:
-- the Placement FYI with the vacancy count, the recipients rule (discharge_fyi_recipients: active PRIMARY holders,
-- else backups), the suppress switch and the WARNING-only exception block. The trigger is not touched.
--
-- The task: task_type 'resident_moved_out', title "Resident moved out: <name> (<Mon D>)", the same text the FYI
-- carried (name, home, date, reason type; no money, no health detail), reviewer = assignee so Mark done closes
-- it, due the discharge date or today if later, linked to the resident. One per resident, date and person.
-- exclude_from_task_assignment logins are skipped. No alert or email is written here; the task reminder sweep
-- treats it like any task. discharge_resident() closes alerts, not tasks, so it does not close this one.

set local lock_timeout = '3s';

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

    -- Resident Services: one task per person (replaces the FYI notice). Mark done closes it.
    for r in select f.user_id
               from public.discharge_fyi_recipients('resident_services_coordinator') f
               join public.user_profile up on up.id = f.user_id
              where not coalesce(up.exclude_from_task_assignment, false) loop
      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, reviewer_id, status, source_entity_type, source_entity_id,
                               department, facility_id, last_activity_at)
      select 'Resident moved out: ' || coalesce(nullif(v_name, ''), 'A resident') || ' (' || to_char(v_date, 'Mon FMDD') || ')',
             v_base || ' Mark this task completed once you have seen it.',
             'Mark done once you have read it. Nothing else to do.',
             greatest(v_date, (now() at time zone 'America/Los_Angeles')::date), 'normal', 'auto', 'resident_moved_out',
             r.user_id, r.user_id, 'pending', 'resident', new.id,
             'resident_services', v_fac_id, now()
       where not exists (select 1 from public.task x
                          where x.task_type = 'resident_moved_out'
                            and x.source_entity_id = new.id
                            and x.assigned_to = r.user_id
                            and x.title = 'Resident moved out: ' || coalesce(nullif(v_name, ''), 'A resident') || ' (' || to_char(v_date, 'Mon FMDD') || ')');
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

revoke all on function public.discharge_fyi_notify() from public, anon, authenticated;
