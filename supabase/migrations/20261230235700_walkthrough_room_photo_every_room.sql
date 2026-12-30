-- Every room owes its whole-room photo at Submit, not only rooms with an answer (owner rule 2026-12-29: "at least one for every room").
-- Before this, walkthrough_submit owed a room's photo only once something in that room's section was answered, so a direct call could
-- skip a whole room. The screen already asked for every room it draws; this makes the database ask for the same rooms (see the
-- comment in the function). walkthrough_submit = the live body from 20261230231500 with that one block replaced and four variables
-- added. Nothing else changes: no table, no item, no grant.
set local lock_timeout = '3s';

create or replace function public.walkthrough_submit(p_walkthrough_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  w public.walkthrough; r record; v_due date; v_owner uuid; v_repair_owner uuid; v_task uuid; v_title text; v_desc text;
  v_assignee uuid; v_home text; v_n int := 0; v_urgent int := 0; v_tasks jsonb := '[]'::jsonb; v_warn boolean := false;
  v_actor uuid := public.effective_actor_uuid(auth.uid()); rec uuid;
  v_member_route boolean; v_miss_n int; v_miss_labels text;
  v_fix text; v_item_due date; v_extra jsonb; v_extra_n int := 0;
  v_bedrooms int; v_living_rooms int; v_staff_rooms int; v_missing_room text;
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
  -- Which rooms owe a whole-room photo (owner rule 2026-12-29: at least one photo of every room the home has). The same rooms the
  -- screen draws (itemsForHome in src/lib/walkthroughSections.js): kitchen and dining, hallways, living room and bathrooms on every
  -- walkthrough; bedrooms 1..N where N is the home's active resident bedrooms (room types private / shared_male / shared_female, not
  -- inactive, at most 10; a practice walkthrough has no home and is drawn with 4); Living Room 2 when Home Setup says 2 or more living
  -- rooms; the caregiver room unless Home Setup says the home has none. Any room section with an answer also owes its photo (as before).
  if w.facility_id is null then
    v_bedrooms := 4;
  else
    select least(count(*), 10)::int into v_bedrooms from public.room rm
     where rm.facility_id = w.facility_id and rm.room_type in ('private', 'shared_male', 'shared_female')
       and rm.status is distinct from 'inactive';
    select hs.living_rooms, hs.staff_rooms into v_living_rooms, v_staff_rooms from public.home_setup hs where hs.facility_id = w.facility_id;
  end if;
  select split_part(i.label, ':', 1) into v_missing_room
    from public.walkthrough_item i
   where i.active and i.photo_requirement = 'always' and not i.per_resident
     and i.code not in ('EF00', 'RX00')
     and (i.code in ('KD00', 'HW00', 'LR00', 'BA00')
          or (i.section ~ '^bedroom_[0-9]+$' and substring(i.section from '[0-9]+')::int <= v_bedrooms)
          or (i.code = 'L200' and coalesce(v_living_rooms, 0) >= 2)
          or (i.code = 'SR00' and v_staff_rooms is distinct from 0)
          or exists (select 1 from public.walkthrough_answer s join public.walkthrough_item si on si.id = s.item_id
                     where s.walkthrough_id = w.id and si.section = i.section))
     and not exists (select 1 from public.walkthrough_answer a
                     where a.walkthrough_id = w.id and a.item_id = i.id and coalesce(cardinality(a.photo_paths), 0) > 0)
   order by i.sort
   limit 1;
  if v_missing_room is not null then
    return jsonb_build_object('ok', false, 'error', 'A whole-room photo is still needed before submitting: ' || v_missing_room || '.');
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
