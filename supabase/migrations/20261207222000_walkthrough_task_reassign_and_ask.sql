-- Walkthrough repair tasks: leadership can reassign them to an active Maintenance member, and the person holding one can ask the
-- submitter a question (and see whether it is still waiting).
--
-- Owner decisions (Troy, 2026-12-07):
--   1. Leadership (overseer__is_leadership(): executive_director, app_manager, home_director, compliance_manager) can reassign a walkthrough
--      repair task (task_type 'walkthrough_item' WITH an overseer_repair_state row) to any ACTIVE maintenance_group_member. Walkthrough
--      repair tasks only. canReassignTask and src/lib/permissions.js are not touched; task_walkthrough_item_guard is not touched.
--   2. The current assignee (or leadership) can ask the submitter (task.assigned_by) a question. A question never changes the task.
--
-- Adds:
--   * walkthrough_task_reassign(task_id, new_assignee)  SECURITY DEFINER, modeled on maintenance_take_over. Refuses when the task has no
--     repair row, status is not pending / rework, or the target is not an active member with an active login. Writes task_event 'reassigned'.
--   * walkthrough_task_ask(task_id, question)           SECURITY DEFINER. Posts a task_comment of kind 'question' (the kind already exists in
--     task_comment_kind_check since 20261001170620, so no constraint changes), writes task_event 'question_asked', and one system_alert to
--     task.assigned_by. It performs NO update on task at all (status, reviewed_at, assigned_to, updated_at all stay as they were).
--   * maintenance_repair_list (replaced; same columns plus question_state / question_asked_at / question_answered_at / mine).
--
-- "Waiting for answer" rule (derived, nothing stored, no trigger): look at the LATEST 'question' comment on the task. If the submitter
-- (task.assigned_by) has posted any task_comment after it, it is "answered"; otherwise "waiting". No question = "none". Any comment by the
-- submitter counts, whichever composer wrote it, so the Tasks page needs no change. (The approval-request question trigger only acts on
-- task_type 'approval_request' and is not involved.)
--
-- Privacy: the alert carries no question text (system_alert is readable by every signed-in login); the question lives in task_comment only.
-- Touches no money, billing, payer or payout object. Writes no row at migration time.
-- Rollback: supabase/rollbacks/20261207222000_rollback_walkthrough_task_reassign_and_ask.sql

create or replace function public.walkthrough_task_reassign(p_task_id uuid, p_new_assignee uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.task; v_from text; v_to text;
begin
  if auth.uid() is null or not public.overseer__is_leadership() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into t from public.task where id = p_task_id and task_type = 'walkthrough_item'
     and exists (select 1 from public.overseer_repair_state where task_id = p_task_id) for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That repair was not found.'); end if;
  if t.status not in ('pending', 'rework') then return jsonb_build_object('ok', false, 'error', 'That repair is already closed.'); end if;
  if p_new_assignee is null or not exists (
       select 1 from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
        where m.user_id = p_new_assignee and m.active and coalesce(up.is_active, false)) then
    return jsonb_build_object('ok', false, 'error', 'Choose an active member of the Maintenance group.');
  end if;
  if t.assigned_to is not distinct from p_new_assignee then
    return jsonb_build_object('ok', false, 'error', 'That person already has this repair.');
  end if;
  select btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) into v_from from public.user_profile where id = t.assigned_to;
  select btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) into v_to from public.user_profile where id = p_new_assignee;
  update public.task set assigned_to = p_new_assignee, updated_at = now() where id = p_task_id;
  insert into public.task_event (task_id, event, actor_id, detail)
  values (p_task_id, 'reassigned', public.effective_actor_uuid(auth.uid()),
          'Reassigned by leadership from ' || coalesce(nullif(v_from, ''), 'nobody') || ' to ' || coalesce(nullif(v_to, ''), 'a Maintenance member')
          || ' (from_user=' || coalesce(t.assigned_to::text, 'none') || ' to_user=' || p_new_assignee::text || ')');
  return jsonb_build_object('ok', true, 'assigned_to', p_new_assignee);
end $$;

create or replace function public.walkthrough_task_ask(p_task_id uuid, p_question text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.task; v_q text := btrim(coalesce(p_question, '')); v_comment uuid; v_key text;
begin
  if auth.uid() is null or not (public.overseer__is_leadership() or public.overseer__is_member()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  select * into t from public.task where id = p_task_id and task_type = 'walkthrough_item'
     and exists (select 1 from public.overseer_repair_state where task_id = p_task_id) for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That repair was not found.'); end if;
  if not (t.assigned_to = auth.uid() or public.overseer__is_leadership()) then
    raise exception 'Only the person who has this repair can ask a question about it.' using errcode = '42501';
  end if;
  if t.status not in ('pending', 'rework') then return jsonb_build_object('ok', false, 'error', 'That repair is already closed.'); end if;
  if t.assigned_by is null then return jsonb_build_object('ok', false, 'error', 'This repair has no submitter to ask.'); end if;
  if t.assigned_by = auth.uid() then return jsonb_build_object('ok', false, 'error', 'You submitted this finding yourself, so there is no one to ask.'); end if;
  if char_length(v_q) < 3 or char_length(v_q) > 1000 then
    return jsonb_build_object('ok', false, 'error', 'Type your question (3 to 1000 characters).');
  end if;
  insert into public.task_comment (task_id, author_id, body, kind, created_at)
  values (p_task_id, auth.uid(), v_q, 'question', clock_timestamp()) returning id into v_comment;
  insert into public.task_event (task_id, event, actor_id, detail)
  values (p_task_id, 'question_asked', public.effective_actor_uuid(auth.uid()), 'A question was sent to the person who submitted this finding');
  v_key := 'walkthrough_task_question_' || v_comment::text || '_' || t.assigned_by::text;
  insert into public.system_alert
    (alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url, context_key,
     source_entity_type, source_entity_id, triggered_by_action, escalation_status, promotable)
  values
    ('walkthrough_task_question', 'task', 'info', t.assigned_by::text,
     'Question about your walkthrough finding: ' || t.title,
     'Someone working on this finding has a question for you. Open the task and answer in the comments. The repair stays open until it is fixed.',
     '/tasks?task=' || p_task_id::text, v_key, 'task', p_task_id::text, 'walkthrough_task_question', 'none', false)
  on conflict do nothing;
  return jsonb_build_object('ok', true, 'comment_id', v_comment);
end $$;

-- repair list: the live body plus the question state and "mine" (is this repair assigned to the caller)
create or replace function public.maintenance_repair_list(p_status text default 'open') returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_leadership() or public.overseer__is_member()) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_status not in ('open', 'closed', 'all') then return jsonb_build_object('ok', false, 'error', 'Use open, closed or all.'); end if;
  return jsonb_build_object('ok', true, 'repairs', coalesce((
    select jsonb_agg(jsonb_build_object('task_id', t.id, 'facility_id', t.facility_id, 'home_number', f.home_number,
      'home_name', regexp_replace(f.name, '^#\d+\s*', ''), 'item_label', i.label, 'note', a.note, 'due_date', t.due_date,
      'urgent', a.urgent, 'status', t.status, 'assigned_to', t.assigned_to,
      'assigned_name', btrim(coalesce(au.first_name, '') || ' ' || coalesce(au.last_name, '')),
      'on_it_at', s.on_it_at, 'on_it_by_name', btrim(coalesce(ou.first_name, '') || ' ' || coalesce(ou.last_name, '')),
      'photo_count', cardinality(a.photo_paths) + case when s.closed_photo_path is null then 0 else 1 end, 'created_at', t.created_at,
      'mine', t.assigned_to = auth.uid(),
      'question_state', case when qs.asked_at is null then 'none' when qs.answered_at is null then 'waiting' else 'answered' end,
      'question_asked_at', qs.asked_at, 'question_answered_at', qs.answered_at)
      order by a.urgent desc, t.due_date, t.created_at)
    from public.overseer_repair_state s
    join public.task t on t.id = s.task_id
    join public.walkthrough_answer a on a.id = s.answer_id
    join public.walkthrough_item i on i.id = a.item_id
    join public.facility f on f.id = t.facility_id
    left join public.user_profile au on au.id = t.assigned_to
    left join public.user_profile ou on ou.id = s.on_it_by
    left join lateral (
      select q.created_at as asked_at,
             (select min(c.created_at) from public.task_comment c
               where c.task_id = t.id and c.author_id = t.assigned_by and c.created_at > q.created_at) as answered_at
        from public.task_comment q where q.task_id = t.id and q.kind = 'question'
       order by q.created_at desc limit 1) qs on true
    where (p_status = 'all' or (p_status = 'open' and t.status in ('pending', 'rework', 'submitted'))
           or (p_status = 'closed' and t.status in ('approved', 'cancelled')))), '[]'::jsonb));
end $$;

revoke all on function public.maintenance_repair_list(text) from public;
revoke all on function public.maintenance_repair_list(text) from anon;
grant execute on function public.maintenance_repair_list(text) to authenticated, service_role;
revoke all on function public.walkthrough_task_reassign(uuid, uuid) from public;
revoke all on function public.walkthrough_task_reassign(uuid, uuid) from anon;
grant execute on function public.walkthrough_task_reassign(uuid, uuid) to authenticated, service_role;
revoke all on function public.walkthrough_task_ask(uuid, text) from public;
revoke all on function public.walkthrough_task_ask(uuid, text) from anon;
grant execute on function public.walkthrough_task_ask(uuid, text) to authenticated, service_role;

notify pgrst, 'reload schema';
