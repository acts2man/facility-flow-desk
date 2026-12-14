-- Maintenance choice on the weekly walkthrough ("I'll handle it" / "Forward to leadership").
--
-- Owner decisions (2026-12-04):
--   1. On a maintenance finding answered Needs attention or Not met the overseer picks ONE of two boxes; neither is preselected.
--   2. walkthrough_submit REFUSES until every such finding has a pick (plain message naming what is missing). Drafts still save.
--   3. Safety net: a maintenance finding that reaches the task loop with no pick goes to the OVERSEER, never leadership, and its
--      task text and task_event say "Decide: handle it yourself or forward it to leadership."
--   4. "I'll handle it": the task is the overseer's only. No overseer_repair_state row and no Maintenance-group alert or notice.
--   5. "Forward to leadership": the Maintenance Primary (overseer__repair_owner()) with the repair row, exactly as before.
--   6. Urgent items keep today's red alert to the home director and team leads whichever box is ticked. Nothing here touches
--      the urgent-email switch (urgent_email_enabled stays as it is) or the waiting-notice table's design.
--   7. When the overseer closes the task behind an urgent alert, that alert clears from leadership. Reuses the pattern already used by
--      the birthday / cash-envelope / PCP-chase tasks (an AFTER UPDATE OF status trigger on task that stamps resolved_at / resolved_by on the
--      matching system_alert). Only walkthrough_urgent alerts of THIS task's answer are touched, and only when the task becomes 'approved'.
--
-- Changes (everything else in the three functions is the existing, live text, character for character):
--   * walkthrough_answer.maintenance_route text null, CHECK in ('self', 'refer'). One column on the existing answer row, so the saved
--     draft (walkthrough_save_answers / walkthrough_get) carries it and no second table exists.
--   * walkthrough_save_answers: accepts the value, refuses anything else, keeps it ONLY on a maintenance item answered Needs attention or
--     Not met (otherwise stores nothing, so flipping back to Met clears it).
--   * walkthrough_get: returns it on each answer.
--   * walkthrough_submit: the refusal (decision 2), the routing (3, 4, 5), the Maintenance-group alert and notice only for a forward (4, 6).
--   * New trigger function + trigger task_walkthrough_item_clear_urgent_alert (decision 7).
--
-- Money tables, billing objects, payers and payouts are not touched. No row is created, changed or deleted by this file other than the
-- DDL above; live holds 0 answers and 0 tasks of this type today, so there is nothing to backfill.
-- Rollback: supabase/rollbacks/20261204012000_rollback_walkthrough_maintenance_route.sql (restores the three bodies byte for byte).
-- Order: ship after the walkthrough screen change that sends maintenance_route; until then every maintenance finding from an old screen is
-- refused at Submit with the message above.

alter table public.walkthrough_answer
  add column if not exists maintenance_route text;
alter table public.walkthrough_answer
  drop constraint if exists walkthrough_answer_maintenance_route_check;
alter table public.walkthrough_answer
  add constraint walkthrough_answer_maintenance_route_check check (maintenance_route in ('self', 'refer'));
comment on column public.walkthrough_answer.maintenance_route is
  'Maintenance findings only (Needs attention / Not met): self = the overseer handles it, refer = forward to leadership (the Maintenance Primary). NULL = not picked.';

create or replace function public.walkthrough_save_answers(p_walkthrough_id uuid, p_answers jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; a jsonb; v_item uuid; v_status text; v_paths text[]; v_n int := 0; p text;
  v_route text; v_cat text;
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
      return jsonb_build_object('ok', false, 'error', 'Choose "I''ll handle it" or "Forward to leadership".');
    end if;
    select i.category into v_cat from public.walkthrough_item i where i.id = v_item;
    if v_cat is distinct from 'maintenance' or v_status not in ('needs_attention', 'not_met') then v_route := null; end if;
    select coalesce(array_agg(x), '{}') into v_paths from jsonb_array_elements_text(coalesce(a->'photo_paths', '[]'::jsonb)) x;
    foreach p in array v_paths loop
      if not public.overseer__photo_ok(p, w.id) then return jsonb_build_object('ok', false, 'error', 'A photo path is not valid.'); end if;
    end loop;
    insert into public.walkthrough_answer (walkthrough_id, item_id, status, note, urgent, photo_paths, resident_label, maintenance_route)
    values (w.id, v_item, v_status, nullif(btrim(a->>'note'), ''), coalesce((a->>'urgent')::boolean, false), v_paths,
            nullif(btrim(a->>'resident_label'), ''), v_route)
    on conflict (walkthrough_id, item_id, (coalesce(lower(btrim(resident_label)), ''))) do update
      set status = excluded.status, note = excluded.note, urgent = excluded.urgent, photo_paths = excluded.photo_paths,
          maintenance_route = excluded.maintenance_route, updated_at = now();
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'saved', v_n);
end $$;

create or replace function public.walkthrough_get(p_walkthrough_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare w public.walkthrough;
begin
  select * into w from public.walkthrough where id = p_walkthrough_id;
  if not found or not (w.overseer_id = auth.uid() or (public.overseer__is_leadership() and not w.is_practice)) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'walkthrough', public.overseer__wt_json(w), 'answers', coalesce((
    select jsonb_agg(jsonb_build_object('id', a.id, 'item_id', a.item_id, 'code', i.code, 'label', i.label, 'status', a.status,
      'note', a.note, 'urgent', a.urgent, 'photo_paths', a.photo_paths, 'resident_label', a.resident_label, 'maintenance_route', a.maintenance_route, 'task_id', a.task_id) order by i.sort, i.code)
    from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id where a.walkthrough_id = w.id), '[]'::jsonb));
end $$;

create or replace function public.walkthrough_submit(p_walkthrough_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  w public.walkthrough; r record; v_due date; v_owner uuid; v_repair_owner uuid; v_task uuid; v_title text; v_desc text;
  v_assignee uuid; v_home text; v_n int := 0; v_urgent int := 0; v_tasks jsonb := '[]'::jsonb; v_warn boolean := false;
  v_actor uuid := public.effective_actor_uuid(auth.uid()); rec uuid;
  v_miss_n int; v_miss_labels text; v_undecided boolean; v_member_route boolean;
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
  if exists (select 1 from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
             where a.walkthrough_id = w.id and i.photo_requirement = 'required' and a.status <> 'na' and cardinality(a.photo_paths) = 0) then
    return jsonb_build_object('ok', false, 'error', 'A photo is required on one of the items you answered.');
  end if;

  -- Every maintenance finding (Needs attention / Not met) needs one pick: "I'll handle it" or "Forward to leadership".
  select count(*), string_agg(q.label, '; ' order by q.rn) filter (where q.rn <= 3) into v_miss_n, v_miss_labels
  from (select i.label, row_number() over (order by i.sort, i.code, a.id) rn
        from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
        where a.walkthrough_id = w.id and i.category = 'maintenance' and a.status in ('needs_attention', 'not_met')
          and a.maintenance_route is null) q;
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
  select f.home_number into v_home from public.facility f where f.id = w.facility_id;

  for r in
    select a.id answer_id, a.status, a.note, a.urgent, a.resident_label, a.maintenance_route, i.label, i.category, i.find_it_first
    from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
    where a.walkthrough_id = w.id and a.status in ('needs_attention', 'not_met') and a.task_id is null
    order by i.sort, i.code, a.id
  loop
    -- Only "Forward to leadership" goes to the Maintenance Primary. "I'll handle it" stays with the overseer. A maintenance
    -- finding with no pick (the refusal above should make that impossible) also stays with the overseer, never leadership.
    v_member_route := coalesce(r.category = 'maintenance' and r.maintenance_route = 'refer', false);
    v_undecided := coalesce(r.category = 'maintenance' and r.maintenance_route is null, false);
    v_assignee := case when v_member_route then v_repair_owner else w.overseer_id end;
    v_title := case when r.find_it_first and r.category = 'shopping' then 'Find it: ' || r.label else r.label end;
    v_desc := 'Home #' || coalesce(v_home, '?') || ' walkthrough, ' || to_char(w.walkthrough_date, 'Mon DD')
      || case when r.resident_label is not null then E'\nFor: ' || r.resident_label else '' end
      || case when r.note is not null then E'\n' || r.note else '' end
      || case when r.urgent then E'\nMARKED UNSAFE RIGHT NOW.' else '' end
      || case when v_undecided then E'\nDecide: handle it yourself or forward it to leadership.' else '' end;
    insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status, facility_id)
    values ('walkthrough_item', v_title, v_desc,
            case when r.category = 'maintenance' then 'The repair is finished. Add a note, and a photo of the finished fix if you can.'
                 else 'The item is resolved. Add a short note when you close it.' end,
            v_due, v_assignee, v_actor, case when r.urgent then 'high' else 'normal' end, 'auto', 'pending', w.facility_id)
    returning id into v_task;
    update public.walkthrough_answer set task_id = v_task where id = r.answer_id;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_task, 'created', 'pending', v_actor, 'From the weekly walkthrough'
      || case when v_undecided then '. Decide: handle it yourself or forward it to leadership.'
              when r.category = 'maintenance' and r.maintenance_route = 'self' then ' (the overseer is handling it)'
              when v_member_route then ' (forwarded to leadership)' else '' end
      || case when v_assignee is null then ' (no owner found)' else '' end);
    if v_member_route then
      insert into public.overseer_repair_state (task_id, answer_id) values (v_task, r.answer_id);
    end if;
    if v_assignee is null then v_warn := true; end if;
    v_n := v_n + 1;
    v_tasks := v_tasks || jsonb_build_object('task_id', v_task, 'label', r.label, 'category', r.category, 'urgent', r.urgent, 'due_date', v_due, 'assigned_to', v_assignee,
      'maintenance_route', r.maintenance_route);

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

  update public.walkthrough set status = 'submitted', submitted_at = now() where id = w.id;
  return jsonb_build_object('ok', true, 'already_submitted', false, 'tasks_created', v_n, 'urgent_alerts', v_urgent,
    'routing_warning', v_warn, 'tasks', v_tasks);
end $$;

-- ── decision 7: closing the overseer's task clears the red alert behind it ──────────────────────────
-- No walkthrough_item task had any such link (the existing task-close triggers are birthday / cash envelope / PCP chase / recurring only).
-- The task is tied to its answer through walkthrough_answer.task_id; the alert through source_entity_id = the answer id.
create or replace function public.task_walkthrough_item_clear_urgent_alert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.system_alert al
     set resolved_at = now(), resolved_by = 'walkthrough_task_closed', updated_at = now()
    from public.walkthrough_answer a
   where a.task_id = new.id
     and al.resolved_at is null
     and al.alert_type = 'walkthrough_urgent'
     and al.source_entity_type = 'walkthrough_answer'
     and al.source_entity_id = a.id::text;
  return null;
end $$;
revoke all on function public.task_walkthrough_item_clear_urgent_alert() from public, anon, authenticated;

drop trigger if exists trg_task_walkthrough_item_clear_urgent_alert on public.task;
create trigger trg_task_walkthrough_item_clear_urgent_alert
  after update of status on public.task
  for each row
  when (new.task_type = 'walkthrough_item' and new.status = 'approved' and old.status is distinct from 'approved')
  execute function public.task_walkthrough_item_clear_urgent_alert();

-- grants for the three replaced functions stay exactly as the core migration set them (signed-in logins and service_role only)
revoke all on function public.walkthrough_save_answers(uuid, jsonb) from public, anon;
grant execute on function public.walkthrough_save_answers(uuid, jsonb) to authenticated, service_role;
revoke all on function public.walkthrough_get(uuid) from public, anon;
grant execute on function public.walkthrough_get(uuid) to authenticated, service_role;
revoke all on function public.walkthrough_submit(uuid) from public, anon;
grant execute on function public.walkthrough_submit(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
