-- Walkthrough rules from the overseer meetings of 2026-12-29 (owner and Home Director). Data rows plus one task text; no answer,
-- task or billing row is touched, and nothing is deleted.
--
--   1. Outlets are a VISUAL check on the walkthrough: not broken, no exposed wires, cover plate on. A dead outlet is noted so
--      maintenance can go out. The reset-button (GFCI) test is not part of the walkthrough or the monthly task (it was added
--      2026-12-29 and taken back the same day): BA08 and RX12 are turned off (active = false, old answers keep pointing at them),
--      KD05 and every room's outlet item now say what to look at. The monthly filter task's line about what the walkthrough
--      checks drops "reset-button (GFCI)". generate_overseer_filter_tasks is the live body (md5(prosrc)
--      677074d3474adbc83f1c01fc6709fb16, read 2026-12-31) with that one string changed.
--   2. A photo is needed on any item marked Needs attention or Not met, except documents and files: every room item that was
--      'optional' becomes 'required_if_problem'. Left as they are: forms (resident and staff files), compliance (posted
--      documents), resident_care and resident_check (people, not the building; no photos of residents).
--   3. Bedroom linens: the bed list adds the fitted sheet and the flat sheet (one spare set per resident stays).
--   4. Repositioning (R10): the schedule must also be recorded on the MAR.

set local lock_timeout = '3s';

-- 1. outlets: visual check only ------------------------------------------------------------------------------------------------
update public.walkthrough_item
   set active = false, updated_at = now()
 where code in ('BA08', 'RX12') and active;

update public.walkthrough_item
   set label = 'Electrical outlets are not broken, have cover plates and no exposed wires',
       check_text = 'Look at each outlet: nothing cracked or broken, cover plate on, no wires showing. Visual check only; you do not need to plug anything in.',
       looks_like = 'A cracked or broken outlet, a missing cover plate, exposed wires, scorch marks, or an outlet staff say does not work.',
       then_text = 'Needs attention with a photo and a note saying where it is, so maintenance can go out. Stop using a broken or scorched outlet. A task is created.',
       updated_at = now()
 where code = 'KD05';

update public.walkthrough_item
   set label = case when label ilike '%(check at least one)%'
                    then 'Electrical outlets are not broken, have cover plates and no exposed wires (check at least one)'
                    else 'Electrical outlets are not broken, have cover plates and no exposed wires' end,
       check_text = 'Look at the outlets: nothing cracked or broken, cover plate on, no wires showing. Visual check only.',
       looks_like = 'A cracked or broken outlet, a missing cover plate, exposed wires, scorch marks, or an outlet staff say does not work.',
       then_text = 'Needs attention with a photo and a note saying where it is, so maintenance can go out. A task is created.',
       updated_at = now()
 where code in ('B0114','B0214','B0314','B0414','B0514','B0614','B0714','B0814','B0914','B1014','HW06','LR05','L205');

-- 2. photo on every Needs attention / Not met, except documents and files ------------------------------------------------------
update public.walkthrough_item
   set photo_requirement = 'required_if_problem', updated_at = now()
 where photo_requirement = 'optional'
   and section not in ('forms', 'compliance', 'resident_care', 'resident_check');

-- 3. bedroom linens -------------------------------------------------------------------------------------------------------------
update public.walkthrough_item
   set check_text = 'On each bed: a blanket or comforter, a fitted sheet, a flat sheet, a mattress cover, a mattress pad, a bed skirt, a box spring and a bed frame. Spare: one extra set of bedding for each resident in the home.',
       looks_like = 'A bed missing any of: a blanket or comforter, a fitted sheet, a flat sheet, a mattress cover, a mattress pad, a bed skirt, a box spring, a bed frame. Or no spare set of bedding.',
       updated_at = now()
 where code in ('B0108','B0208','B0308','B0408','B0508','B0608','B0708','B0808','B0908','B1008');

-- 4. repositioning also on the MAR ----------------------------------------------------------------------------------------------
update public.walkthrough_item
   set check_text = 'Ask staff for the schedule and look at the resident. Each turn must also be recorded on the resident''s MAR. House standard.',
       looks_like = 'Resident left in one position, skin redness, or turns not recorded on the MAR.',
       updated_at = now()
 where code = 'R10';

-- 5. monthly filter task: what the walkthrough checks ---------------------------------------------------------------------------
create or replace function public.generate_overseer_filter_tasks(
  p_dry_run boolean default true,
  p_date    date    default null
)
returns table (
  action         text,
  assignee_email text,
  home_number    text,
  title          text,
  due_date       date
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today  constant date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_months constant text[] := array['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
                                    'September', 'October', 'November', 'December'];
  v_ac     constant text := 'Every filter was checked. Press "Filters replaced" if you changed any (add before and after photos), '
                            || 'or "Not needed this month" if they were all still clean.';
  v_due    date;
  v_month  text;
  v_by     uuid;
  v_key    uuid;
  v_title  text;
  v_task   uuid;
  v_fkey   uuid;
  v_ftitle text;
  v_fac    constant text := 'Every food item in the fridge, freezer and pantry was checked and anything expired was thrown out, '
                            || 'and a fire extinguisher is in the home. If the extinguisher is missing, say so in a comment and make a maintenance request.';
  v_n      integer := 0;
  v_homes  integer;
  r        record;
  h        record;
begin
  if not public.recurring_task_occurs_on('monthly_first_work_day', null, null, v_today, null) then
    return query select 'not a trigger day (runs on the first business day of the month, Pacific)'::text,
                        null::text, null::text, null::text, null::date;
    return;
  end if;

  v_due   := public.add_work_days(v_today, 2);
  v_month := to_char(v_today, 'YYYY-MM');

  -- Attribution only: the earliest active app_manager, found by ROLE (same lookup as the birthday tasks).
  select up.id into v_by
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where fa.assigned_role = 'app_manager' and coalesce(up.is_active, false)
   order by up.created_at
   limit 1;

  for r in
    select distinct on (up.id)
           up.id,
           lower(up.email) as email,
           coalesce(up.exclude_from_task_assignment, false) as excluded
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and public.normalize_role(fa.assigned_role) = 'home_overseer'
     order by up.id
  loop
    v_n := v_n + 1;

    if r.excluded then
      return query select 'skipped: excluded from task assignment'::text, r.email, null::text, null::text, null::date;
      continue;
    end if;

    v_homes := 0;
    for h in
      select d.facility_id, d.home_number, d.home_name
        from public.overseer__duty_homes(r.id) d
        join public.facility f on f.id = d.facility_id
       where f.status = 'active'
         and f.facility_type = 'main'
         and d.home_number ~ '^\d+$'
         and d.home_number <> '5'
       order by d.home_number::int
    loop
      v_homes := v_homes + 1;
      v_key   := md5('overseer_filter_change:' || v_month || ':' || h.facility_id::text)::uuid;
      v_title := 'Monthly filter check - Home #' || h.home_number;

      -- Monthly food and fire extinguisher check (owner request 2026-12-29), its own task so the filter task keeps its two buttons.
      v_fkey   := md5('overseer_monthly_food_safety:' || v_month || ':' || h.facility_id::text)::uuid;
      v_ftitle := 'Monthly food and fire extinguisher check - Home #' || h.home_number;
      if exists (select 1 from public.task t
                  where t.task_type = 'overseer_monthly_food_safety'
                    and t.source_entity_id = v_fkey
                    and t.assigned_to = r.id) then
        return query select 'skipped: already created'::text, r.email, h.home_number, v_ftitle, v_due;
      elsif p_dry_run then
        return query select 'would create'::text, r.email, h.home_number, v_ftitle, v_due;
      else
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                                 facility_id, last_activity_at)
        values (v_ftitle,
                'Monthly food and fire extinguisher check for ' || v_months[extract(month from v_today)::int] || ' at Home #'
                  || h.home_number || coalesce(' (' || nullif(h.home_name, '') || ')', '') || '.' || chr(10)
                  || '- Food: check the expiration date on all food in the fridge, freezer and pantry. Throw out anything expired.' || chr(10)
                  || '- Fire extinguisher: make sure one is in the home, where it belongs (they are sometimes taken). Missing: say so in a comment and make a maintenance request.' || chr(10)
                  || 'The weekly walkthrough still checks that the extinguisher is charged and easy to reach, and that leftovers are dated.',
                v_fac, v_due, 'normal', 'auto', 'overseer_monthly_food_safety',
                r.id, v_by, r.id, 'pending', 'overseer_monthly_food_safety', v_fkey,
                h.facility_id, now())
        on conflict do nothing
        returning id into v_task;
        if v_task is null then
          return query select 'skipped: already created'::text, r.email, h.home_number, v_ftitle, v_due;
        else
          return query select 'created'::text, r.email, h.home_number, v_ftitle, v_due;
        end if;
        v_task := null;
      end if;

      if exists (select 1 from public.task t
                  where t.task_type = 'overseer_filter_change'
                    and t.source_entity_id = v_key
                    and t.assigned_to = r.id) then
        return query select 'skipped: already created'::text, r.email, h.home_number, v_title, v_due;
        continue;
      end if;

      if p_dry_run then
        return query select 'would create'::text, r.email, h.home_number, v_title, v_due;
        continue;
      end if;

      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               facility_id, last_activity_at)
      values (v_title,
              'Monthly filter check for ' || v_months[extract(month from v_today)::int] || ' at Home #'
                || h.home_number || coalesce(' (' || nullif(h.home_name, '') || ')', '') || '.' || chr(10)
                || 'Look at every air filter in the home.' || chr(10)
                || '- Dirty: replace it. Take a photo of the old and the new filter, write the date on the new one, then press "Filters replaced".' || chr(10)
                || '- All still clean: press "Not needed this month".' || chr(10)
                || 'Smoke alarms, outlets and exit chimes are checked on the weekly walkthrough, not here. '
                || 'Team Hub: Level 10 Playbook, "Monthly HVAC filter check".',
              v_ac, v_due, 'normal', 'auto', 'overseer_filter_change',
              r.id, v_by, r.id, 'pending', 'overseer_filter_change', v_key,
              h.facility_id, now())
      on conflict do nothing
      returning id into v_task;

      if v_task is null then
        return query select 'skipped: already created'::text, r.email, h.home_number, v_title, v_due;
      else
        return query select 'created'::text, r.email, h.home_number, v_title, v_due;
      end if;
      v_task := null;
    end loop;

    if v_homes = 0 then
      return query select 'skipped: no homes assigned'::text, r.email, null::text, null::text, null::date;
    end if;
  end loop;

  if v_n = 0 then
    return query select 'no overseers found'::text, null::text, null::text, null::text, null::date;
  end if;
end;
$$;

revoke all on function public.generate_overseer_filter_tasks(boolean, date) from public, anon, authenticated;
