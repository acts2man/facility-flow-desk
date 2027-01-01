-- "Resident moved out" task also goes to dual-role Resident Services holders, as one shared task.
--
-- Owner direction (2026-12-31, via the project coordinator): Julie Vunimatana is moving from Team Lead to RSC and
-- holds RSC in full as a dual role (public.functional_dual_role, 2026-12-18), so she gets the moved-out task as
-- well as the main-role RSC. Read from that table, never a name. Each person gets a copy (a task has one
-- assignee); trigger trg_task_close_moved_out_siblings (next migration, 20270103212400) closes the other open
-- copies the moment one is marked done, the CRM's usual shared-task pattern (birthday report, cash envelope).
-- Only the RSC recipient query of discharge_fyi_notify() changes; the Placement FYI, the backfill rules and
-- billing are untouched. No table is altered here.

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

    -- Resident Services: one shared task (a copy per person; the first Mark done closes all).
    -- Recipients: the usual RSC rule (active main-role holders, else backups) PLUS anyone who holds
    -- Resident Services in full as a dual role (public.functional_dual_role). One copy each; finishing
    -- one closes the others (trigger trg_task_close_moved_out_siblings).
    for r in select x.user_id
               from (select f.user_id from public.discharge_fyi_recipients('resident_services_coordinator') f
                     union
                     select up2.id
                       from public.functional_dual_role d
                       join public.user_profile up2 on lower(up2.email) = d.user_email
                      where coalesce(up2.is_active, false)
                        and public.normalize_role(d.role) = 'resident_services_coordinator') x
               join public.user_profile up on up.id = x.user_id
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

-- Closes the other open copies of the same moved-out task once one is marked done.
create or replace function public.task_close_moved_out_siblings()
 returns trigger
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $fn$
declare
  v_closer uuid := coalesce(auth.uid(), new.assigned_to);
  v_name   text;
  v_note   text;
  v_now    timestamptz := now();
  v_sib    record;
begin
  if new.task_type is distinct from 'resident_moved_out' or new.source_entity_id is null then
    return null;
  end if;
  select nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), '')
    into v_name from public.user_profile up where up.id = v_closer;
  v_note := 'Closed automatically - done by ' || coalesce(v_name, 'a teammate');

  for v_sib in
    select t.id, t.status from public.task t
     where t.task_type = 'resident_moved_out'
       and t.source_entity_id = new.source_entity_id
       and t.title is not distinct from new.title
       and t.id <> new.id
       and t.status in ('pending', 'rework', 'submitted')
     for update
  loop
    update public.task t
       set status = 'approved', reviewed_at = coalesce(t.reviewed_at, v_now),
           closed_at = coalesce(t.closed_at, v_now), last_activity_at = v_now, review_note = v_note
     where t.id = v_sib.id and t.status in ('pending', 'rework', 'submitted');
    if not found then continue; end if;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_sib.id, 'approved', v_sib.status, 'approved', v_closer, v_note);
    update public.system_alert a set resolved_at = v_now, resolved_by = 'moved_out_sibling_close'
     where a.resolved_at is null
       and ((a.source_entity_type = 'task' and a.source_entity_id = v_sib.id::text) or a.task_id = v_sib.id);
  end loop;
  return null;
end;
$fn$;

revoke all on function public.task_close_moved_out_siblings() from public, anon, authenticated;
