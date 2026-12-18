-- Walkthrough wrap-up: who fixes each finding, and the caregiver list (owner decisions 2026-12-18).
--
-- After the last section the overseer sees every item she marked Needs attention or Not met and picks who fixes it:
--   Caregiver  - it goes on the printed caregiver list she hands the caregivers. She still gets the task (titled
--                "Caregivers: ...") so the CRM keeps a record and she can check it was done. Each item has its own due date
--                (Thursday unless she changes it).
--   I'll fix it - her own task, as before (she may pick its due date too).
--   Leadership - a maintenance item goes to the Maintenance Primary exactly as "Forward to leadership" always did; any other
--                item goes to the Home Director (if there is none, the first active Executive Director).
-- She can also type her own lines onto the caregiver list; each becomes one task of hers, due the day she picked.
--
-- WHAT THIS ADDS
--   1. walkthrough_answer.fix_by ('caregiver' | 'self' | 'leadership') and fix_due (date), both nullable. NULL = the old rule.
--   2. walkthrough.caregiver_extras (jsonb array of {text, due_date}), default '[]'.
--   3. walkthrough__leadership_owner(): internal, no client grant.
--   4. walkthrough_set_fix_plan(walkthrough, plan, extras): the overseer's own DRAFT walkthrough only (real auth.uid()), writes
--      only those columns (and keeps maintenance_route in step for maintenance findings). Due dates: today to 60 days out.
--   5. walkthrough_submit: live's body (md5 e2006d134508790b6453ef43f0811387) plus the who-fixes routing and the extra lines.
--      Nothing else changes: the photo, urgent and route refusals, alerts, outbox, practice branch and portal gate are as they were.
--
-- Not touched: walkthrough_save_answers, walkthrough_get, grants on any table, any billing, payroll or resident object.
-- Re-running is safe. Rollback: supabase/rollbacks/20261218153500_rollback_walkthrough_fix_plan.sql.

-- 1. columns ------------------------------------------------------------------------------------------------------------
alter table public.walkthrough_answer add column if not exists fix_by text;
alter table public.walkthrough_answer add column if not exists fix_due date;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'walkthrough_answer_fix_by_check') then
    alter table public.walkthrough_answer add constraint walkthrough_answer_fix_by_check
      check (fix_by is null or fix_by in ('caregiver', 'self', 'leadership'));
  end if;
end $$;
comment on column public.walkthrough_answer.fix_by is
  'Who fixes this finding, picked by the overseer at the end of the walkthrough: caregiver (on the caregiver list), self, leadership. NULL = the old rule (maintenance_route).';
comment on column public.walkthrough_answer.fix_due is 'The due date the overseer picked for a caregiver or self finding. NULL = the walkthrough''s Thursday.';

alter table public.walkthrough add column if not exists caregiver_extras jsonb not null default '[]'::jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'walkthrough_caregiver_extras_array') then
    alter table public.walkthrough add constraint walkthrough_caregiver_extras_array check (jsonb_typeof(caregiver_extras) = 'array');
  end if;
end $$;
comment on column public.walkthrough.caregiver_extras is
  'Lines the overseer typed onto the caregiver list herself: [{text, due_date}]. Each becomes one task of hers at Submit.';

-- 2. who "Leadership" means for a finding that is not a repair ----------------------------------------------------------
create or replace function public.walkthrough__leadership_owner() returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select up.id from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email)
      where fa.assigned_role = 'home_director' and coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false)
      order by up.created_at, up.id limit 1),
    (select up.id from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email)
      where fa.assigned_role = 'executive_director' and coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false)
      order by up.created_at, up.id limit 1))
$$;
revoke all on function public.walkthrough__leadership_owner() from public, anon, authenticated;
grant execute on function public.walkthrough__leadership_owner() to service_role;

-- 3. the overseer's plan ------------------------------------------------------------------------------------------------
create or replace function public.walkthrough_set_fix_plan(p_walkthrough_id uuid, p_plan jsonb, p_extras jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  w public.walkthrough; e jsonb; v_item uuid; v_fix text; v_due date; v_raw text; v_found int; v_n int := 0;
  v_today date := public.overseer__today(); v_extras jsonb := '[]'::jsonb; v_text text;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if w.status <> 'draft' then return jsonb_build_object('ok', false, 'error', 'This walkthrough is already submitted.'); end if;
  if jsonb_typeof(coalesce(p_plan, '[]'::jsonb)) <> 'array' or jsonb_typeof(coalesce(p_extras, '[]'::jsonb)) <> 'array' then
    return jsonb_build_object('ok', false, 'error', 'The list could not be read. Try again.');
  end if;
  if jsonb_array_length(coalesce(p_extras, '[]'::jsonb)) > 30 then
    return jsonb_build_object('ok', false, 'error', 'The caregiver list can have at most 30 lines of your own.');
  end if;

  -- A fresh plan every time: an earlier pick on an item that is no longer a problem never rides along.
  update public.walkthrough_answer set fix_by = null, fix_due = null where walkthrough_id = w.id and (fix_by is not null or fix_due is not null);

  for e in select x from jsonb_array_elements(coalesce(p_plan, '[]'::jsonb)) x loop
    v_raw := e->>'item_id';
    if v_raw is null or v_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return jsonb_build_object('ok', false, 'error', 'An item on your list could not be found. Try again.');
    end if;
    v_item := v_raw::uuid;
    v_fix := e->>'fix_by';
    if v_fix is null or v_fix not in ('caregiver', 'self', 'leadership') then
      return jsonb_build_object('ok', false, 'error', 'Pick Caregiver, I''ll fix it or Leadership on every item.');
    end if;
    v_due := null;
    v_raw := nullif(btrim(e->>'due_date'), '');
    if v_raw is not null and v_fix <> 'leadership' then
      if v_raw !~ '^\d{4}-\d{2}-\d{2}$' then return jsonb_build_object('ok', false, 'error', 'A due date is not a real date.'); end if;
      begin v_due := v_raw::date; exception when others then return jsonb_build_object('ok', false, 'error', 'A due date is not a real date.'); end;
      if v_due < v_today or v_due > v_today + 60 then
        return jsonb_build_object('ok', false, 'error', 'Pick a due date between today and 60 days from now.');
      end if;
    end if;
    update public.walkthrough_answer a
       set fix_by = v_fix, fix_due = v_due,
           maintenance_route = case when i.category = 'maintenance' and a.status in ('needs_attention', 'not_met')
                                    then case when v_fix = 'leadership' then 'refer' else 'self' end
                                    else a.maintenance_route end,
           updated_at = now()
      from public.walkthrough_item i
     where i.id = a.item_id and a.walkthrough_id = w.id and a.item_id = v_item
       and coalesce(lower(btrim(a.resident_label)), '') = coalesce(lower(btrim(e->>'resident_label')), '')
       and a.status in ('needs_attention', 'not_met');
    get diagnostics v_found = row_count;
    if v_found = 0 then
      return jsonb_build_object('ok', false, 'error', 'An item on your list is not saved yet. Check your signal and try again.');
    end if;
    v_n := v_n + 1;
  end loop;

  for e in select x from jsonb_array_elements(coalesce(p_extras, '[]'::jsonb)) x loop
    v_text := btrim(coalesce(e->>'text', ''));
    if v_text = '' then continue; end if;
    if length(v_text) > 200 then return jsonb_build_object('ok', false, 'error', 'A line on the caregiver list is too long (200 letters at most).'); end if;
    v_due := null;
    v_raw := nullif(btrim(e->>'due_date'), '');
    if v_raw is not null then
      if v_raw !~ '^\d{4}-\d{2}-\d{2}$' then return jsonb_build_object('ok', false, 'error', 'A due date is not a real date.'); end if;
      begin v_due := v_raw::date; exception when others then return jsonb_build_object('ok', false, 'error', 'A due date is not a real date.'); end;
      if v_due < v_today or v_due > v_today + 60 then
        return jsonb_build_object('ok', false, 'error', 'Pick a due date between today and 60 days from now.');
      end if;
    end if;
    v_extras := v_extras || jsonb_build_array(jsonb_build_object('text', v_text, 'due_date', v_due));
  end loop;
  update public.walkthrough set caregiver_extras = v_extras where id = w.id;

  return jsonb_build_object('ok', true, 'saved', v_n, 'extras', jsonb_array_length(v_extras));
end $$;
revoke all on function public.walkthrough_set_fix_plan(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.walkthrough_set_fix_plan(uuid, jsonb, jsonb) to authenticated, service_role;

-- 4. walkthrough_submit -------------------------------------------------------------------------------------------------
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
    select a.id answer_id, a.status, a.note, a.urgent, a.resident_label, a.maintenance_route, a.fix_by, a.fix_due,
           i.label, i.category, i.find_it_first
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
