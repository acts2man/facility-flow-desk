-- Whole-room photo in every room section of the walkthrough (owner rule 2026-12-29):
--   "a requirement of one whole room picture for every category, like hallway, bedroom, living room, kitchen, so we can see the
--    entire image and be able to zoom in and see if they missed anything ... Any category that isn't resident files or staff
--    files or documents and forms."
--
-- 1. walkthrough_submit: the live body (md5 42a28b83ccdc34518016540c1a90a5b4, from 20261230190500) with the 'always' block split in
--    two. The front (EF00) and back (RX00) photos are still owed on every walkthrough. A room photo is owed once anything in that
--    room's section was answered (bedrooms past the home's count, Living Room 2 when not added and the caregiver room when there is
--    none are never shown, so they can never be answered). Nothing else in the function changes.
-- 2. 16 new items with photo setting 'always' (a photo on every answer, N/A included), each first in its section: KD00 kitchen and
--    dining, HW00 hallways, LR00 living room, L200 Living Room 2, B0100..B1000 bedrooms 1-10, BA00 bathrooms (one photo of each
--    bathroom on the one item), SR00 caregiver room. Plus LD00 laundry and GA00 garage with setting 'required' (photo on every
--    answer except N/A), because many homes have no laundry room or garage and N/A must stay possible there.
-- Left out on purpose (owner: not resident files, staff files, documents or forms): compliance postings, toxins, forms, resident
-- care, resident check. The front and back already have EF00 / RX00.
-- Category 'cleaning' (no maintenance route question), bucket 'other'. No existing item is changed or switched off.
-- Rollback-free additive change except the function body; the previous body is in 20261230190500.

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

  -- 'always' (owner rules 2026-12-29): the main photo of the front and of the back of the home, "no matter what, met or not met",
  -- and one whole-room photo for every room section (kitchen, hallways, living rooms, each bedroom, bathrooms, caregiver room).
  -- An 'always' item must be answered, with at least one photo, whatever the answer (N/A included). A photo list that is empty or
  -- missing counts as no photo. The front (EF00) and back (RX00) photos are owed on every walkthrough. A room photo is owed once
  -- the overseer has answered anything in that room's section: a home does not show bedrooms past its count, Living Room 2 unless
  -- it was added, or the caregiver room when it has none, so the database cannot owe a photo for a room the screen never offered
  -- (the screen itself asks for every room photo it shows before Submit).
  if exists (select 1 from public.walkthrough_item i
             where i.active and i.photo_requirement = 'always' and not i.per_resident
               and i.code in ('EF00', 'RX00')
               and not exists (select 1 from public.walkthrough_answer a
                               where a.walkthrough_id = w.id and a.item_id = i.id and coalesce(cardinality(a.photo_paths), 0) > 0)) then
    return jsonb_build_object('ok', false, 'error', 'Take the main photo of the front and the back of the home before submitting.');
  end if;
  if exists (select 1 from public.walkthrough_item i
             where i.active and i.photo_requirement = 'always' and not i.per_resident
               and i.code not in ('EF00', 'RX00')
               and exists (select 1 from public.walkthrough_answer s join public.walkthrough_item si on si.id = s.item_id
                           where s.walkthrough_id = w.id and si.section = i.section)
               and not exists (select 1 from public.walkthrough_answer a
                               where a.walkthrough_id = w.id and a.item_id = i.id and coalesce(cardinality(a.photo_paths), 0) > 0)) then
    return jsonb_build_object('ok', false, 'error', 'Take the whole-room photo in each room you checked before submitting.');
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

insert into public.walkthrough_item
  (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket, looks_like, check_text, then_text, active)
values
  ('KD00', 'kitchen_dining', 'Kitchen and Dining Room', 1204,
   'Whole-room photo of the kitchen and dining room',
   'cleaning', false, 'always', false, false, false, 'other',
   'Clutter, dirty counters or floors, anything out of place.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('HW00', 'hallways', 'Hallway(s)', 1300,
   'Whole-room photo of the hallway(s): one photo of each hallway',
   'cleaning', false, 'always', false, false, false, 'other',
   'Clutter on the floor, blocked exits, poor lighting.',
   'Stand at one end so the whole hallway shows. Take one photo of each hallway (add more photos on this item). A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('LR00', 'living_room', 'Living Room(s)', 1400,
   'Whole-room photo of the living room',
   'cleaning', false, 'always', false, false, false, 'other',
   'Clutter, dirty floors or furniture, trip hazards.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('L200', 'living_room_2', 'Living Room 2', 1459,
   'Whole-room photo of Living Room 2',
   'cleaning', false, 'always', false, false, false, 'other',
   'Clutter, dirty floors or furniture, trip hazards.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('B0100', 'bedroom_1', 'Bedroom 1', 1530,
   'Whole-room photo of Bedroom 1',
   'cleaning', false, 'always', false, false, false, 'other',
   'Unmade bed, clutter, trip hazards, dirty floors.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('B0200', 'bedroom_2', 'Bedroom 2', 1560,
   'Whole-room photo of Bedroom 2',
   'cleaning', false, 'always', false, false, false, 'other',
   'Unmade bed, clutter, trip hazards, dirty floors.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('B0300', 'bedroom_3', 'Bedroom 3', 1590,
   'Whole-room photo of Bedroom 3',
   'cleaning', false, 'always', false, false, false, 'other',
   'Unmade bed, clutter, trip hazards, dirty floors.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('B0400', 'bedroom_4', 'Bedroom 4', 1620,
   'Whole-room photo of Bedroom 4',
   'cleaning', false, 'always', false, false, false, 'other',
   'Unmade bed, clutter, trip hazards, dirty floors.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('B0500', 'bedroom_5', 'Bedroom 5', 1650,
   'Whole-room photo of Bedroom 5',
   'cleaning', false, 'always', false, false, false, 'other',
   'Unmade bed, clutter, trip hazards, dirty floors.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('B0600', 'bedroom_6', 'Bedroom 6', 1680,
   'Whole-room photo of Bedroom 6',
   'cleaning', false, 'always', false, false, false, 'other',
   'Unmade bed, clutter, trip hazards, dirty floors.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('B0700', 'bedroom_7', 'Bedroom 7', 1710,
   'Whole-room photo of Bedroom 7',
   'cleaning', false, 'always', false, false, false, 'other',
   'Unmade bed, clutter, trip hazards, dirty floors.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('B0800', 'bedroom_8', 'Bedroom 8', 1740,
   'Whole-room photo of Bedroom 8',
   'cleaning', false, 'always', false, false, false, 'other',
   'Unmade bed, clutter, trip hazards, dirty floors.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('B0900', 'bedroom_9', 'Bedroom 9', 1770,
   'Whole-room photo of Bedroom 9',
   'cleaning', false, 'always', false, false, false, 'other',
   'Unmade bed, clutter, trip hazards, dirty floors.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('B1000', 'bedroom_10', 'Bedroom 10', 1800,
   'Whole-room photo of Bedroom 10',
   'cleaning', false, 'always', false, false, false, 'other',
   'Unmade bed, clutter, trip hazards, dirty floors.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('BA00', 'bathrooms', 'Bathroom(s)', 2000,
   'Whole-room photo of each bathroom: one photo of each bathroom',
   'cleaning', false, 'always', false, false, false, 'other',
   'Dirty toilet, sink or floor, no grab bars, clutter.',
   'Stand in the doorway so the whole bathroom shows. Take one photo of each bathroom (add more photos on this item). A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('SR00', 'staff_room', 'Caregiver Room', 2499,
   'Whole-room photo of the caregiver room: one photo of each caregiver room',
   'cleaning', false, 'always', false, false, false, 'other',
   'Clutter, dirty floors, resident items stored here.',
   'Stand in the doorway so the whole room shows. Take one photo of each caregiver room (add more photos on this item). A photo is needed on every visit, whatever the answer.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('LD00', 'laundry', 'Laundry Room', 2099,
   'Whole-room photo of the laundry room',
   'cleaning', false, 'required', false, false, false, 'other',
   'Lint, clutter, chemicals left out.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed whenever the home has a laundry room. No laundry room: answer N/A.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true),
  ('GA00', 'garage', 'Garage', 2199,
   'Whole-room photo of the garage',
   'cleaning', false, 'required', false, false, false, 'other',
   'Clutter, blocked exits, chemicals left out.',
   'Stand in the doorway or a corner so the whole room shows in one photo. Leadership zooms in on it to check what was missed. A photo is needed whenever the home has a garage. No garage: answer N/A.',
   'Met: take the photo. Needs attention or Not met: take the photo and add a note. A task is created.', true)
on conflict (code) do nothing;

-- Self-check: the 16 room photo items are active 'always', LD00 / GA00 are active 'required', and EF00 / RX00 are untouched.
do $chk$
begin
  if (select count(*) from public.walkthrough_item where active and photo_requirement = 'always'
        and code in ('KD00','HW00','LR00','L200','B0100','B0200','B0300','B0400','B0500','B0600','B0700','B0800','B0900','B1000','BA00','SR00')) <> 16 then
    raise exception 'whole-room photos: expected 16 active always-photo room items';
  end if;
  if (select count(*) from public.walkthrough_item where active and photo_requirement = 'required' and code in ('LD00','GA00')) <> 2 then
    raise exception 'whole-room photos: expected LD00 and GA00 active with a required photo';
  end if;
  if (select count(*) from public.walkthrough_item where active and photo_requirement = 'always' and code in ('EF00','RX00')) <> 2 then
    raise exception 'whole-room photos: EF00 / RX00 changed';
  end if;
end
$chk$;
