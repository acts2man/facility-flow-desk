-- Forms section, Option B (owner decision 2026-12-18): one tick per FORM, per person, with the choices
-- Missing / Out of date / Worn / N/A.
-- * Resident files: the one F01 question ("Resident file ... LIC 604A, LIC 601, ...") becomes 12 questions, one per form, asked
--   for every resident by name (per_resident). F01 is switched off, so its past answers stay as they were.
-- * Caregiver files: the one F02 question becomes 13 questions, one per item in the file, asked for each caregiver by first name
--   (who is on shift today plus 2 others). F02 is switched off the same way.
-- * walkthrough_answer.form_issue records WHICH choice she picked: 'missing' or 'out_of_date' (saved as Not met) or 'worn'
--   (saved as Needs attention). N/A is status 'na' with no form_issue. Kept only on a 'files' item answered Needs attention or
--   Not met, so a stale pick can never ride along (the same rule as maintenance_route).
-- * walkthrough_get returns form_issue; walkthrough_submit titles a form task "Resident file: LIC 602 (Out of date)".
-- Nothing is deleted. Re-running is safe (if not exists / on conflict do nothing / create or replace).

-- 1. The choice ----------------------------------------------------------------------------------------------------------
alter table public.walkthrough_answer add column if not exists form_issue text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'walkthrough_answer_form_issue_check') then
    alter table public.walkthrough_answer add constraint walkthrough_answer_form_issue_check
      check (form_issue is null or form_issue in ('missing', 'out_of_date', 'worn'));
  end if;
end $$;
comment on column public.walkthrough_answer.form_issue is
  'Forms section: which choice was picked on a file item (missing / out_of_date = Not met, worn = Needs attention). Null otherwise.';

-- 2. One question per form ------------------------------------------------------------------------------------------------
insert into public.walkthrough_item
  (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket, looks_like, check_text, then_text, active)
select v.code, 'forms', 'Forms', v.sort, v.label, 'files', false, 'optional', false, true, false, 'licensing_compliance',
       'Missing, past its date, or worn (bent, torn, smudged).',
       v.check_text,
       'Pick Missing, Out of date or Worn. A task is created.', true
from (values
  ('F01-604A',   2611, 'LIC 604A',  'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.'),
  ('F01-601',    2612, 'LIC 601',   'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.'),
  ('F01-602',    2613, 'LIC 602',   'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.'),
  ('F01-603A',   2614, 'LIC 603A',  'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.'),
  ('F01-625',    2615, 'LIC 625',   'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.'),
  ('F01-605A',   2616, 'LIC 605A',  'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.'),
  ('F01-627C',   2617, 'LIC 627C',  'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.'),
  ('F01-613C',   2618, 'LIC 613C',  'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.'),
  ('F01-621',    2619, 'LIC 621',   'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.'),
  ('F01-9158',   2620, 'LIC 9158',  'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.'),
  ('F01-406',    2621, 'LIC 406',   'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.'),
  ('F01-PUB325', 2622, 'PUB 325',   'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.'),
  ('F02-ID',     2625, 'ID / Passport', 'Look in the caregiver''s file. Rule: 22 CCR 87412. Unchecked against official text.'),
  ('F02-501',    2626, 'LIC 501',   'Look in the caregiver''s file. Rule: 22 CCR 87412. Unchecked against official text.'),
  ('F02-CPR',    2627, 'CPR',       'Look in the caregiver''s file. Rule: 22 CCR 87412. Unchecked against official text.'),
  ('F02-503',    2628, 'LIC 503 Health Screening Report / Physical Clearance', 'Look in the caregiver''s file. Rule: 22 CCR 87412. Unchecked against official text.'),
  ('F02-TB',     2629, 'TB result', 'Look in the caregiver''s file. Rule: 22 CCR 87412. Unchecked against official text.'),
  ('F02-9163',   2630, 'LIC 9163 / CCLD Clearance Letter', 'Look in the caregiver''s file. Rule: 22 CCR 87412. Unchecked against official text.'),
  ('F02-9182',   2631, 'LIC 9182',  'Look in the caregiver''s file. Rule: 22 CCR 87412. Unchecked against official text.'),
  ('F02-508',    2632, 'LIC 508',   'Look in the caregiver''s file. Rule: 22 CCR 87412. Unchecked against official text.'),
  ('F02-SOC341A',2633, 'SOC 341A',  'Look in the caregiver''s file. Rule: 22 CCR 87412. Unchecked against official text.'),
  ('F02-9052',   2634, 'LIC 9052',  'Look in the caregiver''s file. Rule: 22 CCR 87412. Unchecked against official text.'),
  ('F02-40HR',   2635, '40 Hour Training', 'Look in the caregiver''s file. Rule: 22 CCR 87412. Unchecked against official text.'),
  ('F02-W4',     2636, 'W-4',       'Look in the caregiver''s file. House standard.'),
  ('F02-308',    2637, 'LIC 308 (designated responsible person)', 'Look in the caregiver''s file. Rule: 22 CCR 87412. Unchecked against official text.')
) as v(code, sort, label, check_text)
on conflict (code) do nothing;

update public.walkthrough_item set active = false where code in ('F01', 'F02');

-- 3. walkthrough_save_answers: the live body plus form_issue --------------------------------------------------------------
create or replace function public.walkthrough_save_answers(p_walkthrough_id uuid, p_answers jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare w public.walkthrough; a jsonb; v_item uuid; v_status text; v_paths text[]; v_n int := 0; p text;
  v_route text; v_cat text; v_issue text;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if w.status <> 'draft' then return jsonb_build_object('ok', false, 'error', 'This walkthrough is already submitted.'); end if;
  if jsonb_typeof(p_answers) is distinct from 'array' then return jsonb_build_object('ok', false, 'error', 'Answers must be a list.'); end if;
  for a in select * from jsonb_array_elements(p_answers) loop
    v_item := nullif(a->>'item_id', '')::uuid;
    v_status := a->>'status';
    if v_item is null or not exists (select 1 from public.walkthrough_item where id = v_item and active) then
      return jsonb_build_object('ok', false, 'error', 'An answer points at an item that does not exist.');
    end if;
    if v_status not in ('met', 'needs_attention', 'not_met', 'na') then
      return jsonb_build_object('ok', false, 'error', 'Pick Met, Needs attention, Not met or N/A.');
    end if;
    -- the maintenance choice: only 'self' or 'refer'. Kept only on a maintenance item answered Needs attention or Not met;
    -- on anything else it is stored as nothing, so a stale choice can never ride along.
    v_route := nullif(btrim(a->>'maintenance_route'), '');
    if v_route is not null and v_route not in ('self', 'refer') then
      return jsonb_build_object('ok', false, 'error', 'Choose \"I''ll handle it\" or \"Forward to leadership\".');
    end if;
    select i.category into v_cat from public.walkthrough_item i where i.id = v_item;
    if v_cat is distinct from 'maintenance' or v_status not in ('needs_attention', 'not_met') then v_route := null; end if;
    -- the Forms choice (owner decision 2026-12-18): Missing / Out of date (Not met) or Worn (Needs attention). Kept only on a
    -- 'files' item answered Needs attention or Not met, the same way as the maintenance choice.
    v_issue := nullif(btrim(a->>'form_issue'), '');
    if v_issue is not null and v_issue not in ('missing', 'out_of_date', 'worn') then
      return jsonb_build_object('ok', false, 'error', 'Pick Missing, Out of date, Worn or N/A.');
    end if;
    if v_cat is distinct from 'files' or v_status not in ('needs_attention', 'not_met') then v_issue := null; end if;
    select coalesce(array_agg(x), '{}') into v_paths from jsonb_array_elements_text(coalesce(a->'photo_paths', '[]'::jsonb)) x;
    foreach p in array v_paths loop
      if not public.overseer__photo_ok(p, w.id) then return jsonb_build_object('ok', false, 'error', 'A photo path is not valid.'); end if;
    end loop;
    insert into public.walkthrough_answer (walkthrough_id, item_id, status, note, urgent, photo_paths, resident_label, maintenance_route, form_issue)
    values (w.id, v_item, v_status, nullif(btrim(a->>'note'), ''), coalesce((a->>'urgent')::boolean, false), v_paths,
            nullif(btrim(a->>'resident_label'), ''), v_route, v_issue)
    on conflict (walkthrough_id, item_id, (coalesce(lower(btrim(resident_label)), ''))) do update
      set status = excluded.status, note = excluded.note, urgent = excluded.urgent, photo_paths = excluded.photo_paths,
          maintenance_route = excluded.maintenance_route, form_issue = excluded.form_issue, updated_at = now();
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'saved', v_n);
end $$;
revoke all on function public.walkthrough_save_answers(uuid, jsonb) from public, anon;
grant execute on function public.walkthrough_save_answers(uuid, jsonb) to authenticated, service_role;

-- 4. walkthrough_get: the live body plus form_issue -----------------------------------------------------------------------
create or replace function public.walkthrough_get(p_walkthrough_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare w public.walkthrough;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id;
  if not found or not (w.overseer_id = auth.uid() or (public.overseer__is_leadership() and not w.is_practice)) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'walkthrough', public.overseer__wt_json(w), 'answers', coalesce((
    select jsonb_agg(jsonb_build_object('id', a.id, 'item_id', a.item_id, 'code', i.code, 'label', i.label, 'status', a.status,
      'note', a.note, 'urgent', a.urgent, 'photo_paths', a.photo_paths, 'resident_label', a.resident_label, 'maintenance_route', a.maintenance_route,
      'form_issue', a.form_issue, 'task_id', a.task_id) order by i.sort, i.code)
    from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id where a.walkthrough_id = w.id), '[]'::jsonb),
    'entered_after_checkout', case when w.departure_at is null then null else (
      select jsonb_build_object('count', count(*), 'first_at', min(a.created_at), 'last_at', max(a.created_at))
      from public.walkthrough_answer a where a.walkthrough_id = w.id and a.created_at > w.departure_at
      having count(*) > 0) end);
end $$;
revoke all on function public.walkthrough_get(uuid) from public, anon;
grant execute on function public.walkthrough_get(uuid) to authenticated, service_role;

-- 5. walkthrough_submit: the body of 20261218153500 plus the Forms title ---------------------------------------------------
create or replace function public.walkthrough_submit(p_walkthrough_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  w public.walkthrough; r record; v_due date; v_owner uuid; v_repair_owner uuid; v_task uuid; v_title text; v_desc text;
  v_assignee uuid; v_home text; v_n int := 0; v_urgent int := 0; v_tasks jsonb := '[]'::jsonb; v_warn boolean := false;
  v_actor uuid := public.effective_actor_uuid(auth.uid()); rec uuid;
  v_miss_n int; v_miss_labels text; v_undecided boolean; v_member_route boolean;
  v_fix text; v_lead_owner uuid; v_lead_route boolean; v_item_due date; v_extra jsonb; v_extra_n int := 0;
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
  -- The photo rule. 'required' is unchanged: any answer that is not N/A needs a photo. 'required_if_problem' needs one only when the
  -- answer is Needs attention or Not met (so Met and N/A are exempt, and changing a problem answer to Met lifts the requirement).
  -- 'optional' never blocks. The message is the one this function has always returned.
  if exists (select 1 from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
             where a.walkthrough_id = w.id and a.status <> 'na' and cardinality(a.photo_paths) = 0
               and (i.photo_requirement = 'required'
                    or (i.photo_requirement = 'required_if_problem' and a.status in ('needs_attention', 'not_met')))) then
    return jsonb_build_object('ok', false, 'error', 'A photo is required on one of the items you answered.');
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
  v_lead_owner := public.walkthrough__leadership_owner();
  select f.home_number into v_home from public.facility f where f.id = w.facility_id;

  for r in
    select a.id answer_id, a.status, a.note, a.urgent, a.resident_label, a.maintenance_route, a.fix_by, a.fix_due, a.form_issue,
           i.label, i.category, i.find_it_first, i.code
    from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
    where a.walkthrough_id = w.id and a.status in ('needs_attention', 'not_met') and a.task_id is null
    order by i.sort, i.code, a.id
  loop
    -- Only "Forward to leadership" goes to the Maintenance Primary. "I'll handle it" stays with the overseer. A maintenance
    -- finding with no pick (the refusal above should make that impossible) also stays with the overseer, never leadership.
    -- Who fixes it (owner decision 2026-12-18): Caregiver (on the printed caregiver list; the overseer gets the task so she can
    -- check it was done), I'll fix it (the overseer), Leadership (a maintenance item goes to the Maintenance Primary exactly as
    -- "Forward to leadership" always did; any other item goes to the Home Director). No pick = the old rule.
    v_fix := coalesce(r.fix_by, case when r.category = 'maintenance' and r.maintenance_route = 'refer' then 'leadership' else 'self' end);
    v_member_route := coalesce(r.category = 'maintenance' and v_fix = 'leadership', false);
    v_lead_route := coalesce(r.category is distinct from 'maintenance' and v_fix = 'leadership', false);
    v_undecided := coalesce(r.category = 'maintenance' and r.maintenance_route is null and r.fix_by is null, false);
    v_assignee := case when v_member_route then v_repair_owner when v_lead_route then coalesce(v_lead_owner, w.overseer_id) else w.overseer_id end;
    v_item_due := case when v_fix in ('caregiver', 'self') then coalesce(r.fix_due, v_due) else v_due end;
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
      || case when r.urgent then E'\nMARKED UNSAFE RIGHT NOW.' else '' end
      || case when v_undecided then E'\nDecide: handle it yourself or forward it to leadership.' else '' end
      || case when v_fix = 'caregiver' then E'\nOn the caregiver list. Check the caregivers finished it, then close this task.' else '' end
      || case when v_lead_route then E'\nSent to leadership by the overseer.' else '' end;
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
      || case when v_undecided then '. Decide: handle it yourself or forward it to leadership.'
              when r.category = 'maintenance' and r.maintenance_route = 'self' then ' (the overseer is handling it)'
              when v_member_route then ' (forwarded to leadership)'
              when v_lead_route then ' (sent to leadership)'
              when v_fix = 'caregiver' then ' (on the caregiver list)' else '' end
      || case when v_assignee is null or (v_lead_route and v_lead_owner is null) then ' (no owner found)' else '' end);
    if v_member_route then
      insert into public.overseer_repair_state (task_id, answer_id) values (v_task, r.answer_id);
    end if;
    if v_assignee is null or (v_lead_route and v_lead_owner is null) then v_warn := true; end if;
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
      -- a forwarded repair also alerts each Maintenance member who is not already covered by the role alert
      -- ("I'll handle it" stays between the overseer and the home director / team leads)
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

notify pgrst, 'reload schema';
