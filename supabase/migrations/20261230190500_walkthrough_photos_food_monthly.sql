-- Walkthrough asks from the owner, 2026-12-29 (evening). Data rows plus one function change; no answer, task or billing row is touched.
--
--   1. "Exterior of home front and rear NO MATTER WHAT, MET OR NOT MET, must take at least 1 main photo of the front of home including
--      yard, front of home / screens / door area."  A fourth photo setting, 'always': a photo on every answer (N/A included), and the
--      item must be answered before Submit. Two new items carry it: EF00 (front) and RX00 (back). walkthrough_submit is the live body
--      (md5(prosrc) 391f64162164cfb978cde8ed53734af5, read 2026-12-30) plus one block after the photo rule. Client twin:
--      photoRequired() / firstBlocker() in src/lib/walkthroughAnswers.js.
--   2. Food supply hint (P25): 3 meals a day x beds x 2 days (perishable) and x 7 days (non-perishable), with the 10-bed example.
--      The screen adds the home's own numbers from its bed count (foodSupplyLine in src/lib/walkthroughSections.js).
--   3. Kitchen: leftovers labeled with the date they were made and thrown out 2 days after that date (new KD11).
--   4. Hallways: night lights light the hallway (new HW12).
--   5. Living room: LR08 ("Activities: area and supplies ready for residents") repeated P32 ("designated activity area with
--      supplies"); LR08 is turned off (active = false; nothing deleted, old answers keep pointing at it).
--   6. Bedroom linens (B0108..B1008) and the bathroom linen supply (P37): what must be on each bed, and one spare set of bedding per
--      resident.
--   7. Monthly (same first-business-day job as the filter check): a second task per home, "Monthly food and fire extinguisher
--      check - Home #N": check the expiration date on all food and throw out anything expired, and make sure a fire extinguisher is
--      in the home (they are sometimes taken). The weekly in-person check (P29) stays on every walkthrough.
--   8. Resident forms: LIC 603 (Preplacement Appraisal Information) as its own box, separate from LIC 603A, just before it.
--      A plain form row like LIC 601 (the CRM keeps no LIC 603 date, so no "in the CRM" line and no 2-week renew rule).

set local lock_timeout = '3s';

-- 1a. the fourth photo setting -----------------------------------------------------------------------------------------------
alter table public.walkthrough_item drop constraint if exists walkthrough_item_photo_requirement_check;
alter table public.walkthrough_item
  add constraint walkthrough_item_photo_requirement_check
  check (photo_requirement in ('optional', 'required', 'required_if_problem', 'always'));

comment on column public.walkthrough_item.photo_requirement is
  'optional = never needed; required = needed on every answer except N/A; required_if_problem = needed only on Needs attention / Not met; always = needed on every answer including N/A, and the item must be answered before Submit (2026-12-29).';

-- 1b. walkthrough_submit: the live body plus the 'always' block ----------------------------------------------------------------
create or replace function public.walkthrough_submit(p_walkthrough_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  w public.walkthrough; r record; v_due date; v_owner uuid; v_repair_owner uuid; v_task uuid; v_title text; v_desc text;
  v_assignee uuid; v_home text; v_n int := 0; v_urgent int := 0; v_tasks jsonb := '[]'::jsonb; v_warn boolean := false;
  v_actor uuid := public.effective_actor_uuid(auth.uid()); rec uuid;
  v_member_route boolean; v_miss_n int; v_miss_labels text;
  v_fix text; v_item_due date; v_extra jsonb; v_extra_n int := 0;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if w.status = 'submitted' then
    return jsonb_build_object('ok', true, 'already_submitted', true, 'tasks_created', 0, 'urgent_alerts', 0,
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('task_id', a.task_id, 'label', i.label, 'category', i.category))
         from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id where a.walkthrough_id = w.id and a.task_id is not null), '[]'::jsonb));
  end if;
  if w.status <> 'draft' then return jsonb_build_object('ok', false, 'error', 'This walkthrough was cancelled.'); end if;
  if w.arrival_at is null or w.departure_at is null then
    return jsonb_build_object('ok', false, 'error', 'Record your arrival and departure photos before submitting.');
  end if;
  if not exists (select 1 from public.walkthrough_answer where walkthrough_id = w.id) then
    return jsonb_build_object('ok', false, 'error', 'Answer at least one item before submitting.');
  end if;
  if exists (select 1 from public.walkthrough_answer where walkthrough_id = w.id and urgent and status not in ('needs_attention', 'not_met')) then
    return jsonb_build_object('ok', false, 'error', 'An urgent item must be marked Needs attention or Not met.');
  end if;
  -- Every maintenance finding (Needs attention / Not met) needs one pick: "I'll handle it" or "Forward to leadership".
  select count(*), string_agg(q.label, '; ' order by q.rn) filter (where q.rn <= 3) into v_miss_n, v_miss_labels
  from (select i.label, row_number() over (order by i.sort, i.code, a.id) rn
        from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
        where a.walkthrough_id = w.id and i.category = 'maintenance' and a.status in ('needs_attention', 'not_met')
          and a.maintenance_route is null and a.fix_by is null) q;
  if v_miss_n > 0 then
    return jsonb_build_object('ok', false, 'error',
      'Choose "I''ll handle it" or "Forward to leadership" on each maintenance item you marked Needs attention or Not met. Still missing: '
      || v_miss_labels || case when v_miss_n > 3 then ' and ' || (v_miss_n - 3) || ' more' else '' end
      || '. Your answers are saved as a draft.');
  end if;

  -- The photo rule. 'required' is unchanged: any answer that is not N/A needs a photo. 'required_if_problem' needs one only when the
  -- answer is Needs attention or Not met (so Met and N/A are exempt, and changing a problem answer to Met lifts the requirement).
  -- 'optional' never blocks. The message is the one this function has always returned. ('always' is checked just below.)
  if exists (select 1 from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
             where a.walkthrough_id = w.id and a.status <> 'na' and cardinality(a.photo_paths) = 0
               and (i.photo_requirement = 'required'
                    or (i.photo_requirement = 'required_if_problem' and a.status in ('needs_attention', 'not_met')))) then
    return jsonb_build_object('ok', false, 'error', 'A photo is required on one of the items you answered.');
  end if;

  -- 'always' (owner rule 2026-12-29): the main photo of the front and of the back of the home, "no matter what, met or not met".
  -- Every active 'always' item must be answered, with at least one photo, whatever the answer (N/A included). A photo list that is
  -- empty or missing counts as no photo.
  if exists (select 1 from public.walkthrough_item i
             where i.active and i.photo_requirement = 'always'
               and not exists (select 1 from public.walkthrough_answer a
                               where a.walkthrough_id = w.id and a.item_id = i.id and coalesce(cardinality(a.photo_paths), 0) > 0)) then
    return jsonb_build_object('ok', false, 'error', 'Take the main photo of the front and the back of the home before submitting.');
  end if;

  if w.is_practice then
    update public.walkthrough set status = 'submitted', submitted_at = now() where id = w.id;
    return jsonb_build_object('ok', true, 'already_submitted', false, 'tasks_created', 0, 'urgent_alerts', 0, 'practice', true,
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('label', i.label, 'category', i.category, 'urgent', a.urgent))
         from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
         where a.walkthrough_id = w.id and a.status in ('needs_attention', 'not_met')), '[]'::jsonb));
  end if;

  if not public.overseer__home_ok(w.facility_id) then raise exception 'This home is not assigned to you.' using errcode = '42501'; end if;
  if not public.overseer__portal_open() then
    return jsonb_build_object('ok', false, 'error', 'Submit opens ' || to_char(public.overseer__setting('portal_opens_on')::date, 'FMDay Mon FMDD') || '. Your answers are saved as a draft.');
  end if;
  v_due := public.overseer__thursday(w.walkthrough_date);
  v_repair_owner := public.overseer__repair_owner();
  select f.home_number into v_home from public.facility f where f.id = w.facility_id;

  for r in
    select a.id answer_id, a.status, a.note, a.urgent, a.resident_label, a.maintenance_route, a.fix_by, a.fix_due, a.form_issue,
           i.label, i.category, i.find_it_first, i.code
    from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
    where a.walkthrough_id = w.id and a.status in ('needs_attention', 'not_met') and a.task_id is null
    order by i.sort, i.code, a.id
  loop
    -- Who gets the task (owner rule 2026-12-18): a repair she sent to Leadership goes to the Maintenance Primary; everything else,
    -- Caregiver included, to the overseer. Leadership is only offered on a repair; on anything else it is read as "I'll fix it".
    v_fix := coalesce(r.fix_by, case when r.category = 'maintenance' and r.maintenance_route = 'refer' then 'leadership' else 'self' end);
    if v_fix = 'leadership' and r.category is distinct from 'maintenance' then v_fix := 'self'; end if;
    v_member_route := coalesce(r.category = 'maintenance' and v_fix = 'leadership', false);
    v_assignee := case when v_member_route then v_repair_owner else w.overseer_id end;
    v_item_due := case when v_member_route then v_due else coalesce(r.fix_due, v_due) end;
    -- 602 / 603A / 625 with no date picked: the first Thursday at least 2 weeks after the walkthrough (the screen starts on the same day).
    if r.code in ('F01-602', 'F01-603A', 'F01-625') and r.fix_due is null and not v_member_route then
      v_item_due := (w.walkthrough_date + 14) + ((4 - extract(dow from (w.walkthrough_date + 14))::int + 7) % 7);
    end if;
    v_title := case when r.find_it_first and r.category = 'shopping' then 'Find it: ' || r.label else r.label end;
    -- A Forms answer names the file and the choice: "Resident file: LIC 602 (Out of date)".
    if r.code like 'F01-%' then v_title := 'Resident file: ' || v_title;
    elsif r.code like 'F02-%' then v_title := 'Caregiver file: ' || v_title; end if;
    if r.form_issue is not null then
      v_title := v_title || ' (' || case r.form_issue when 'missing' then 'Missing' when 'out_of_date' then 'Out of date' else 'Worn' end || ')';
    end if;
    if v_fix = 'caregiver' then v_title := 'Caregivers: ' || v_title; end if;
    v_desc := 'Home #' || coalesce(v_home, '?') || ' walkthrough, ' || to_char(w.walkthrough_date, 'Mon DD')
      || case when r.resident_label is not null then E'\nFor: ' || r.resident_label else '' end
      || case when r.note is not null then E'\n' || r.note else '' end
      || case when r.code in ('F01-602', 'F01-603A', 'F01-625') then
           E'\nRenew it in the resident''s Compliance tab with Renew + Upload (it asks for the new expiration date). If a current form is already in the binder, do Renew + Upload with that form''s date.'
         else '' end
      || case when r.urgent then E'\nMARKED UNSAFE RIGHT NOW.' else '' end
      || case when v_fix = 'caregiver' then E'\nOn the caregiver list: the caregivers do it, you are responsible. Check they finished it, then close this task.' else '' end
      || case when v_member_route then E'\nFrom the overseer''s walkthrough. She can see your progress and message you on the home''s Maintenance tab.' else '' end;
    insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status, facility_id)
    values ('walkthrough_item', v_title, v_desc,
            case when v_fix = 'caregiver' then 'The caregivers finished it. Check it at the home, then close it with a short note.'
                 when r.category = 'maintenance' then 'The repair is finished. Add a note, and a photo of the finished fix if you can.'
                 else 'The item is resolved. Add a short note when you close it.' end,
            v_item_due, v_assignee, v_actor, case when r.urgent then 'high' else 'normal' end, 'auto', 'pending', w.facility_id)
    returning id into v_task;
    update public.walkthrough_answer set task_id = v_task where id = r.answer_id;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_task, 'created', 'pending', v_actor, 'From the weekly walkthrough'
      || case when v_member_route then ' (sent to Maintenance)'
              when r.category = 'maintenance' and v_fix = 'self' then ' (the overseer is handling it)'
              when v_fix = 'caregiver' then ' (on the caregiver list)' else '' end
      || case when v_assignee is null then ' (no owner found)' else '' end);
    if v_member_route then
      insert into public.overseer_repair_state (task_id, answer_id) values (v_task, r.answer_id);
    end if;
    if v_assignee is null then v_warn := true; end if;
    v_n := v_n + 1;
    v_tasks := v_tasks || jsonb_build_object('task_id', v_task, 'label', r.label, 'category', r.category, 'urgent', r.urgent, 'due_date', v_item_due, 'assigned_to', v_assignee,
      'maintenance_route', r.maintenance_route, 'fix_by', v_fix);

    if r.urgent then
      v_urgent := v_urgent + 1;
      -- one alert for the home director and the team leads (visible in their Alert Center)
      insert into public.system_alert (alert_type, alert_domain, severity, assigned_role, notify_roles, facility_id, triggered_at,
        context_key, title, description, source_entity_type, source_entity_id)
      values ('walkthrough_urgent', 'walkthrough', 'critical', 'home_director', array['home_director', 'compliance_manager'], w.facility_id, now(),
        'walkthrough_urgent:' || r.answer_id, 'Urgent at home #' || coalesce(v_home, '?') || ': ' || r.label,
        'Marked unsafe right now during the weekly walkthrough. Open the home page, Today tab.', 'walkthrough_answer', r.answer_id::text)
      on conflict (context_key) where resolved_at is null do nothing;
      -- a repair also alerts each Maintenance member who is not already covered by the role alert
      if v_member_route then
        insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id, facility_id, triggered_at,
          context_key, title, description, source_entity_type, source_entity_id)
        select 'walkthrough_urgent', 'walkthrough', 'critical', m.user_id::text, w.facility_id, now(),
          'walkthrough_urgent:' || r.answer_id || ':' || m.user_id, 'Urgent repair at home #' || coalesce(v_home, '?') || ': ' || r.label,
          'Marked unsafe right now during the weekly walkthrough. Open the home page, Today tab.', 'walkthrough_answer', r.answer_id::text
        from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
        where m.active and coalesce(up.is_active, false)
          and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) and fa.assigned_role in ('home_director', 'compliance_manager'))
        on conflict (context_key) where resolved_at is null do nothing;
      end if;
      -- one waiting notice per person (a team lead who is also the Primary gets ONE), for the sandboxed sender to pick up
      for rec in
        select up.id from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email)
         where fa.assigned_role in ('home_director', 'compliance_manager') and coalesce(up.is_active, false)
        union
        select m.user_id from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
         where v_member_route and m.active and coalesce(up.is_active, false)
      loop
        insert into public.overseer_urgent_outbox (answer_id, facility_id, recipient_user_id, subject, body)
        values (r.answer_id, w.facility_id, rec, 'Urgent at home #' || coalesce(v_home, '?') || ': ' || r.label,
                'A walkthrough item was marked unsafe right now at home #' || coalesce(v_home, '?') || ': ' || r.label || '. Open the CRM, the home page, Today tab.')
        on conflict (answer_id, recipient_user_id) do nothing;
      end loop;
    end if;
  end loop;

  -- Lines the overseer typed onto the caregiver list herself: one task each, hers, due the day she picked.
  for v_extra in select x from jsonb_array_elements(coalesce(w.caregiver_extras, '[]'::jsonb)) x loop
    insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status, facility_id)
    values ('walkthrough_item', 'Caregivers: ' || (v_extra->>'text'),
            'Home #' || coalesce(v_home, '?') || ' walkthrough, ' || to_char(w.walkthrough_date, 'Mon DD')
              || E'\nOn the caregiver list (added by the overseer). Check the caregivers finished it, then close this task.',
            'The caregivers finished it. Check it at the home, then close it with a short note.',
            coalesce((v_extra->>'due_date')::date, v_due), w.overseer_id, v_actor, 'normal', 'auto', 'pending', w.facility_id)
    returning id into v_task;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_task, 'created', 'pending', v_actor, 'From the weekly walkthrough (on the caregiver list)');
    v_extra_n := v_extra_n + 1;
    v_tasks := v_tasks || jsonb_build_object('task_id', v_task, 'label', v_extra->>'text', 'category', null, 'urgent', false,
      'due_date', coalesce((v_extra->>'due_date')::date, v_due), 'assigned_to', w.overseer_id, 'fix_by', 'caregiver', 'extra', true);
  end loop;

  update public.walkthrough set status = 'submitted', submitted_at = now() where id = w.id;
  return jsonb_build_object('ok', true, 'already_submitted', false, 'tasks_created', v_n + v_extra_n, 'urgent_alerts', v_urgent,
    'routing_warning', v_warn, 'tasks', v_tasks);
end $$;
revoke all on function public.walkthrough_submit(uuid) from public, anon;
grant execute on function public.walkthrough_submit(uuid) to authenticated, service_role;

-- 1c-4, new items --------------------------------------------------------------------------------------------------------------
insert into public.walkthrough_item
  (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket, looks_like, check_text, then_text, active)
values
  ('EF00', 'exterior_front', 'Exterior Front of home', 1005,
   'Main photo of the front of the home: the front yard, the front of the house, the window screens and the door area',
   'maintenance', false, 'always', false, false, false, 'other',
   'Overgrown yard, trash, torn or missing screens, a damaged door or entry.',
   'Stand where the whole front of the home shows, yard and door included. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('RX00', 'exterior_rear', 'Rear and Side Exterior of home', 2295,
   'Main photo of the back of the home: the back yard and the back of the house',
   'maintenance', false, 'always', false, false, false, 'other',
   'Overgrown yard, debris, a damaged fence, door or patio.',
   'Stand where the back yard and the back of the house show. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('KD11', 'kitchen_dining', 'Kitchen and Dining Room', 1225,
   'Leftovers are labeled with the date they were made, and thrown out 2 days after that date',
   'cleaning', false, 'required_if_problem', false, false, false, 'health_safety',
   'Leftovers with no date, or dated more than 2 days ago.',
   'Open the fridge and read the date on every leftover container.',
   'Throw out anything older than 2 days and anything with no date. Needs attention: photo and a note. A task is created.', true),
  ('HW12', 'hallways', 'Hallway(s)', 1312,
   'Night lights light the hallway enough to walk safely at night',
   'maintenance', false, 'required_if_problem', false, false, false, 'health_safety',
   'A dark hallway, a missing night light or one that does not turn on.',
   'Check that each hallway has working night lights from the bedrooms to the bathroom.',
   'Missing or not working: Needs attention with a photo. A task is created.', true)
on conflict (code) do nothing;

-- 2. food supply hint ----------------------------------------------------------------------------------------------------------
update public.walkthrough_item
   set looks_like = 'Not enough meals on hand for the number of beds.',
       check_text = 'Count the meals on hand: 3 meals a day x the beds in the home x the days. Perishable food for 2 days = 3 x beds x 2 (10 beds = 3 x 10 x 2 = 60 meals). Non-perishable food for 7 days = 3 x beds x 7 (10 beds = 3 x 10 x 7 = 210 meals). Rule: 22 CCR 87555(b)(26). Unchecked against official text.',
       then_text  = 'Photo of the pantry and fridge. Items go to the shopping list.',
       updated_at = now()
 where code = 'P25';

-- 5. living room duplicate -----------------------------------------------------------------------------------------------------
update public.walkthrough_item set active = false, updated_at = now() where code = 'LR08' and active;

-- 6. linens ----------------------------------------------------------------------------------------------------------------------
update public.walkthrough_item
   set looks_like = 'A bed missing any of: a blanket or comforter, a mattress cover, a mattress pad, a bed skirt, a box spring, a bed frame. Or no spare set of bedding.',
       check_text = 'On each bed: at least one blanket or comforter, a mattress cover, a mattress pad, a bed skirt, a box spring and a bed frame. Spare: one extra set of bedding for each resident in the home.',
       then_text  = 'Anything missing: Needs attention and note what is missing. Items go to the shopping list.',
       updated_at = now()
 where code ~ '^B(0[1-9]|10)08$';

update public.walkthrough_item
   set check_text = 'Count linen against residents: one spare set of bedding for each resident, plus wash cloths and towels. Look in the laundry, linen closet and other bedrooms first. Rule: 22 CCR 87307(a)(3)(C). Unchecked against official text.',
       updated_at = now()
 where code = 'P37';

-- 8. LIC 603, separate from LIC 603A ------------------------------------------------------------------------------------------
-- Make room right before 603A: the resident-form rows from 603A on move down one (2614..2622 -> 2615..2623; next item is 2625).
update public.walkthrough_item set sort = sort + 1, updated_at = now()
 where code like 'F01-%' and sort >= 2614
   and not exists (select 1 from public.walkthrough_item where code = 'F01-603');
insert into public.walkthrough_item
  (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket, looks_like, check_text, then_text, active)
select 'F01-603', section, section_label, 2614, 'LIC 603', category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket,
       looks_like, check_text, then_text, true
  from public.walkthrough_item where code = 'F01-601'
on conflict (code) do nothing;

-- 7. monthly food and fire extinguisher task ----------------------------------------------------------------------------------
create unique index if not exists uq_task_overseer_monthly_food_safety_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'overseer_monthly_food_safety';
-- The same job (cron overseer-filter-tasks-daily, first business day of the month) now also makes the food and fire extinguisher
-- task. The filter part below is the body of 20261230061500 unchanged; the new task has its own type and key, so neither can make
-- a second copy of the other, and a month can never get two of either.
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
                || 'Smoke alarms, reset-button (GFCI) outlets and exit chimes are checked on the weekly walkthrough, not here. '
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

-- check ------------------------------------------------------------------------------------------------------------------------
do $chk$
begin
  if (select count(*) from public.walkthrough_item where code in ('EF00', 'RX00', 'KD11', 'HW12', 'P25', 'P37') and active) <> 6 then
    raise exception 'walkthrough asks migration: expected 6 active items';
  end if;
  if exists (select 1 from public.walkthrough_item where code = 'F01-601')
     and not exists (select 1 from public.walkthrough_item w3 join public.walkthrough_item w3a on w3a.code = 'F01-603A'
                      where w3.code = 'F01-603' and w3.active and w3.sort < w3a.sort) then
    raise exception 'walkthrough asks migration: LIC 603 is missing or not before LIC 603A';
  end if;
  if (select count(*) from public.walkthrough_item where photo_requirement = 'always' and active) <> 2 then
    raise exception 'walkthrough asks migration: expected 2 active always-photo items';
  end if;
  if exists (select 1 from public.walkthrough_item where code = 'LR08' and active) then
    raise exception 'walkthrough asks migration: LR08 is still active';
  end if;
end
$chk$;

notify pgrst, 'reload schema';
