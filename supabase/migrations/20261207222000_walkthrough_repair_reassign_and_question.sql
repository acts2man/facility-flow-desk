-- Walkthrough repairs (task_type 'walkthrough_item' that has an overseer_repair_state row): two things Troy asked for.
--
--   1. LEADERSHIP CAN REASSIGN A REPAIR to any ACTIVE Maintenance group member.
--      Leadership = overseer__is_leadership() = primary functional role executive_director, app_manager, home_director or
--      compliance_manager (Team Lead). It is a SEPARATE door from Tasks > Edit: canReassignTask / src/lib/permissions.js are unchanged,
--      and task_walkthrough_item_guard is NOT loosened. The guard refuses a signed-in caller's direct change of assigned_to for
--      everyone; it lets this function through for the same reason it lets maintenance_take_over through: both run as their owner,
--      and the guard waves through any caller whose current_user is not 'authenticated' / 'anon'.
--
--   2. THE PERSON HOLDING THE REPAIR CAN ASK THE SUBMITTER A QUESTION (task.assigned_by), and everyone on the repair list can see
--      whether it is still waiting. Leadership may ask too.
--
-- DOES NOT TOUCH: task_walkthrough_item_guard and its trigger, maintenance_take_over / _mark_on_it / _close, overseer_repair_state,
-- any billing, payroll, resident or access object. No table, column, trigger, policy, cron job or setting is created or changed.
-- task_comment.kind already allows 'question' (20261001170620_approval_questions_resident_notes.sql); its two triggers act on
-- 'approval_request' tasks only, so a question on a repair task passes through them untouched.
--
-- WHO MAY SEE WHAT (§0B): no new table, view, bucket or edge function. system_alert is readable by every signed-in login, so the
-- alert this writes carries the home number and the item label ONLY, never the question text. The question lives on the task's
-- comment thread (and the task_event line), which only the task's parties can read.

-- ── 1. reassign ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.walkthrough_task_reassign(p_task_id uuid, p_new_assignee uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t public.task;
  v_old text; v_new text; v_by text; v_home text; v_label text; v_event uuid;
begin
  if auth.uid() is null or not public.overseer__is_leadership() then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_task_id is null or p_new_assignee is null then
    return jsonb_build_object('ok', false, 'error', 'Choose a repair and a person.');
  end if;
  -- a repair = a walkthrough_item task that has its overseer_repair_state row (the same test maintenance_take_over uses)
  select * into t from public.task
   where id = p_task_id and task_type = 'walkthrough_item'
     and exists (select 1 from public.overseer_repair_state where task_id = p_task_id)
   for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That repair was not found.'); end if;
  if t.status not in ('pending', 'rework') then
    return jsonb_build_object('ok', false, 'error', 'That repair is already closed.');
  end if;
  -- overseer__is_member = an ACTIVE maintenance_group_member whose login is active
  if not public.overseer__is_member(p_new_assignee) then
    return jsonb_build_object('ok', false, 'error', 'Choose an active Maintenance group member.');
  end if;
  if t.assigned_to is not distinct from p_new_assignee then
    return jsonb_build_object('ok', false, 'error', 'That repair is already assigned to that person.');
  end if;

  select coalesce(nullif(btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), ''), 'nobody') into v_old
    from public.user_profile where id = t.assigned_to;
  select coalesce(nullif(btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), ''), 'someone') into v_new
    from public.user_profile where id = p_new_assignee;
  select coalesce(nullif(btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), ''), 'leadership') into v_by
    from public.user_profile where id = auth.uid();

  -- a new person has not seen it yet: the read receipt starts over (the Tasks page does the same on a reassignment)
  update public.task
     set assigned_to = p_new_assignee, acknowledged_at = null, acknowledged_by = null, updated_at = now()
   where id = p_task_id;

  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (p_task_id, 'reassigned', t.status, t.status, public.effective_actor_uuid(auth.uid()),
          coalesce(v_old, 'nobody') || ' -> ' || coalesce(v_new, 'someone') || ' (reassigned by ' || coalesce(v_by, 'leadership') || ')')
  returning id into v_event;

  -- tell the new owner (one alert per reassignment; the event id keeps A -> B -> A -> B from being swallowed by a stale key)
  select f.home_number, i.label into v_home, v_label
    from public.overseer_repair_state s
    join public.walkthrough_answer a on a.id = s.answer_id
    join public.walkthrough_item i on i.id = a.item_id
    left join public.facility f on f.id = t.facility_id
   where s.task_id = p_task_id;
  insert into public.system_alert
    (alert_type, alert_domain, severity, assigned_to_user_id, facility_id, title, description, action_url, context_key,
     source_entity_type, source_entity_id, triggered_by_action, escalation_status, promotable)
  values
    ('task_reassigned', 'task', 'info', p_new_assignee::text, t.facility_id,
     'Repair reassigned to you: ' || coalesce(v_label, 'walkthrough repair'),
     'Home #' || coalesce(v_home, '?') || '. Open Repairs on the home page, Today tab.',
     '/tasks?task=' || p_task_id::text,
     'walkthrough_reassigned_' || p_task_id::text || '_' || v_event::text, 'task', p_task_id::text, 'walkthrough_reassign', 'none', false)
  on conflict do nothing;

  return jsonb_build_object('ok', true, 'assigned_to', p_new_assignee);
end $$;

-- ── 2. ask the submitter a question ─────────────────────────────────────────────────────────────────────────────────────────
-- Callable by the CURRENT ASSIGNEE of the repair or by leadership. It writes a comment of kind 'question', a 'question_asked'
-- event and ONE alert to task.assigned_by. It does not touch the task row at all (status, reviewed_at, assigned_to, last_activity_at
-- all stay as they were): a question is not a rework, not a review and not a reassignment.
create or replace function public.walkthrough_task_ask(p_task_id uuid, p_question text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t public.task;
  v_q text := btrim(coalesce(p_question, ''));
  v_comment uuid; v_by text; v_home text; v_label text;
begin
  if auth.uid() is null then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into t from public.task
   where id = p_task_id and task_type = 'walkthrough_item'
     and exists (select 1 from public.overseer_repair_state where task_id = p_task_id);
  if not found then
    -- do not reveal whether the id exists to someone who may not use this at all
    if not public.overseer__is_leadership() and not public.overseer__is_member() then
      raise exception 'You do not have access to this.' using errcode = '42501';
    end if;
    return jsonb_build_object('ok', false, 'error', 'That repair was not found.');
  end if;
  if not (t.assigned_to = auth.uid() or public.overseer__is_leadership()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if t.status not in ('pending', 'rework') then
    return jsonb_build_object('ok', false, 'error', 'That repair is already closed.');
  end if;
  if char_length(v_q) < 2 then return jsonb_build_object('ok', false, 'error', 'Write your question first.'); end if;
  if char_length(v_q) > 1000 then return jsonb_build_object('ok', false, 'error', 'Keep the question under 1000 characters.'); end if;
  if t.assigned_by is null then
    return jsonb_build_object('ok', false, 'error', 'This repair has no submitter on record to ask.');
  end if;
  if t.assigned_by = auth.uid() then
    return jsonb_build_object('ok', false, 'error', 'You submitted this finding yourself, so there is nobody else to ask.');
  end if;

  insert into public.task_comment (task_id, author_id, body, kind) values (p_task_id, auth.uid(), v_q, 'question')
  returning id into v_comment;

  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (p_task_id, 'question_asked', t.status, t.status, public.effective_actor_uuid(auth.uid()), v_q);

  select coalesce(nullif(btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), ''), 'Maintenance') into v_by
    from public.user_profile where id = auth.uid();
  select f.home_number, i.label into v_home, v_label
    from public.overseer_repair_state s
    join public.walkthrough_answer a on a.id = s.answer_id
    join public.walkthrough_item i on i.id = a.item_id
    left join public.facility f on f.id = t.facility_id
   where s.task_id = p_task_id;
  -- ONE alert per question to the submitter. No question text here: system_alert is readable by every signed-in login.
  insert into public.system_alert
    (alert_type, alert_domain, severity, assigned_to_user_id, facility_id, title, description, action_url, context_key,
     source_entity_type, source_entity_id, triggered_by_action, escalation_status, promotable)
  values
    ('task_walkthrough_question', 'task', 'info', t.assigned_by::text, t.facility_id,
     'Question about your walkthrough finding: ' || coalesce(v_label, 'repair'),
     'Home #' || coalesce(v_home, '?') || '. ' || coalesce(v_by, 'Maintenance') || ' asked you a question. Open the task to read it and reply.',
     '/tasks?task=' || p_task_id::text,
     'walkthrough_question_' || v_comment::text || '_' || t.assigned_by::text, 'task', p_task_id::text, 'walkthrough_question', 'none', false)
  on conflict do nothing;

  return jsonb_build_object('ok', true, 'comment_id', v_comment);
end $$;

-- ── 3. the repair list: who submitted it, and whether a question is still waiting ───────────────────────────────────────────
-- The body is the live body (read 2026-12-07, md5 1c955e563f1afb7c43c17664f9020341 of pg_get_functiondef) plus ONE lateral join and
-- six extra keys; every original key, the filter and the order are unchanged.
--
-- THE RULE (derived on every read, nothing stored, no trigger):
--   asked  = the newest task_comment on the task whose kind is 'question'
--   answer = any comment on the task, written after it, by the submitter (effective_actor_uuid(author) = task.assigned_by, so the
--            owner's own login counts as the Executive Director seat it is attributed to everywhere else)
--   no question -> 'none'; a question with no such later comment -> 'waiting'; with one -> 'answered'.
-- So the submitter answers by posting an ordinary comment on the task (the same box she already uses); a second question puts it
-- back to 'waiting'; a comment from anybody else does not answer it.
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
      'submitter_id', t.assigned_by,
      'submitter_name', btrim(coalesce(su.first_name, '') || ' ' || coalesce(su.last_name, '')),
      'question_state', case when q.asked_at is null then 'none' when q.answered_at is null then 'waiting' else 'answered' end,
      'question_asked_at', q.asked_at, 'question_answered_at', q.answered_at, 'last_question', q.body)
      order by a.urgent desc, t.due_date, t.created_at)
    from public.overseer_repair_state s
    join public.task t on t.id = s.task_id
    join public.walkthrough_answer a on a.id = s.answer_id
    join public.walkthrough_item i on i.id = a.item_id
    join public.facility f on f.id = t.facility_id
    left join public.user_profile au on au.id = t.assigned_to
    left join public.user_profile ou on ou.id = s.on_it_by
    left join public.user_profile su on su.id = t.assigned_by
    left join lateral (
      select lq.created_at as asked_at, lq.body,
             (select min(r.created_at) from public.task_comment r
               where r.task_id = t.id and r.created_at > lq.created_at
                 and public.effective_actor_uuid(r.author_id) is not distinct from t.assigned_by) as answered_at
        from public.task_comment lq
       where lq.task_id = t.id and lq.kind = 'question'
       order by lq.created_at desc limit 1
    ) q on true
    where (p_status = 'all' or (p_status = 'open' and t.status in ('pending', 'rework', 'submitted'))
           or (p_status = 'closed' and t.status in ('approved', 'cancelled')))), '[]'::jsonb));
end $$;

-- ── 4. grants: the same as maintenance_take_over (signed-in logins and service_role; never PUBLIC or anon) ──────────────────
revoke all on function public.walkthrough_task_reassign(uuid, uuid) from public, anon;
revoke all on function public.walkthrough_task_ask(uuid, text) from public, anon;
revoke all on function public.maintenance_repair_list(text) from public, anon;
grant execute on function public.walkthrough_task_reassign(uuid, uuid) to authenticated, service_role;
grant execute on function public.walkthrough_task_ask(uuid, text) to authenticated, service_role;
grant execute on function public.maintenance_repair_list(text) to authenticated, service_role;
