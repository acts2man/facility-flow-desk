-- Overseer "Ask for more time" now also works on tasks made from a walkthrough (task_type 'walkthrough_item') and from a MAR check
-- ('mar_check_item'). Owner decision 2026-12-16: same rule as every other task. The first extension (a new date up to 7 days after the
-- current one) moves the date at once; every later request, or a date more than 7 days out, goes to an approver.
--
-- CHANGES: only the task-type test inside task_extension_submit() and task_extension_decide() (both bodies are otherwise the live ones,
--          byte for byte). The writes those functions make run as the function owner, so task_walkthrough_item_guard and
--          task_mar_check_item_guard (which only refuse signed-in direct edits) are unchanged and still refuse a direct due-date edit;
--          task_due_date_guard stamps original_due_date on the extension, so days_late still counts from the first due date.
-- NOT CHANGED: recurring_task, past_due_timesheets, walkthrough_makeup and approval tasks stay fixed. The duty engine's late alerts
--          (walkthrough / MAR / scorecard, counted from the duty's own due day) read no task date. No alert type, e-mail or table is added.
--          task_extension_notify / approvers / deciders and the sweep are untouched.

create or replace function public.task_extension_submit(p_task_id uuid, p_new_due_date date, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid    uuid := auth.uid();
  v_task   public.task%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_today  date := (now() at time zone 'America/Los_Angeles')::date;
  v_req_id uuid := gen_random_uuid();
  v_apr_id uuid;
  v_name   text;
  v_old    text;
  v_new    text;
  v_alerts integer;
begin
  if v_uid is null then
    raise exception 'Sign in to ask for more time.' using errcode = '42501';
  end if;
  if not (select public.overseer_lock_applies()) then
    raise exception 'Only an Administrator Overseer asks for more time this way.' using errcode = '42501';
  end if;

  select * into v_task from public.task t where t.id = p_task_id for update;
  if not found or v_task.assigned_to is distinct from v_uid then
    raise exception 'You can ask for more time only on a task assigned to you.' using errcode = '42501';
  end if;
  -- Ordinary tasks, plus tasks made from a walkthrough or a MAR check (owner decision 2026-12-16: same rule, one free extension, then
  -- approval). Recurring, past-due-report, make-up and approval tasks keep their own fixed dates.
  if coalesce(v_task.task_type, 'task') not in ('task', 'walkthrough_item', 'mar_check_item') then
    raise exception 'This kind of task has a fixed due date and cannot be extended.' using errcode = '42501';
  end if;
  if v_task.status not in ('pending', 'rework') then
    raise exception 'This task is already closed or waiting for review.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 20 or char_length(v_reason) > 500 then
    raise exception 'Say why you need more time, in 20 to 500 characters.' using errcode = '22023';
  end if;
  if p_new_due_date is null or p_new_due_date <= v_task.due_date or p_new_due_date < v_today then
    raise exception 'Pick a new due date after the current one (and not in the past).' using errcode = '22023';
  end if;
  if exists (select 1 from public.task_extension_request r where r.task_id = p_task_id and r.status = 'pending') then
    raise exception 'This task already has a request for more time waiting for a decision.' using errcode = '23505';
  end if;

  select coalesce(nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''), 'An overseer')
    into v_name from public.user_profile up where up.id = v_uid;
  v_old := to_char(v_task.due_date, 'FMMon FMDD, YYYY');
  v_new := to_char(p_new_due_date, 'FMMon FMDD, YYYY');

  -- ── FREE extension: she extends it herself (counted from the request records, not from original_due_date) ──
  -- Only a date within 7 days of the current due date takes this route. A date further out (and every date on a task that is already
  -- more than 7 days overdue, since a new date cannot be in the past) falls through to the approval route below, and because no
  -- 'self_service' row is written it leaves her free extension unused.
  if p_new_due_date <= v_task.due_date + 7 and public.task_extension_free_available(p_task_id) then
    begin
      insert into public.task_extension_request
        (id, task_id, requested_by, requested_due_date, previous_due_date, reason, kind, status, resolved_by, resolved_at)
      values (v_req_id, p_task_id, v_uid, p_new_due_date, v_task.due_date, v_reason, 'self_service', 'applied', v_uid, now());
    exception when unique_violation then
      raise exception 'This task already used its one extension without approval.' using errcode = '23505';
    end;

    perform set_config('app.task_extension_rpc', 'on', true);
    update public.task
       set due_date         = p_new_due_date,
           reminder_stage   = null,
           last_reminder_at = null,
           last_activity_at = now()
     where id = p_task_id;
    perform set_config('app.task_extension_rpc', 'off', true);

    insert into public.task_event (task_id, event, actor_id, detail)
    values (p_task_id, 'extension_applied', public.effective_actor_uuid(v_uid),
            'Moved the due date from ' || v_old || ' to ' || v_new || ' (first extension, no approval needed). Reason: ' || v_reason);

    v_alerts := public.task_extension_notify(
      'task_extension_notice', v_req_id, p_task_id, 'info',
      'Heads-up: ' || v_name || ' moved a due date',
      v_name || ' used her one extension on "' || coalesce(v_task.title, 'a task') || '": due ' || v_old || ' to ' || v_new
        || '. No action is needed.',
      false);

    return jsonb_build_object('ok', true, 'kind', 'self_service', 'applied', true, 'status', 'applied',
                              'request_id', v_req_id, 'due_date', p_new_due_date, 'heads_up_sent', v_alerts);
  end if;

  -- ── Needs approval (a date more than 7 days out, or the free extension already used): an approver decides; the date does not move until then ──
  perform set_config('app.task_extension_rpc', 'on', true);
  insert into public.task
    (title, description, acceptance_criteria, assigned_to, assigned_by, priority, due_date, facility_id, status, source,
     source_entity_type, source_entity_id, task_type, approval_category, last_activity_at)
  values
    ('Extension request: ' || coalesce(v_task.title, 'task'),
     v_name || ' asks to move "' || coalesce(v_task.title, 'a task') || '" from ' || v_old || ' to ' || v_new || '. Reason: ' || v_reason,
     'Approve or decline the request for more time.',
     v_uid, v_uid, 'normal', v_task.due_date, v_task.facility_id, 'pending', 'auto',
     'task_extension_request', v_req_id, 'approval_request', 'task_extension', now())
  returning id into v_apr_id;
  perform set_config('app.task_extension_rpc', 'off', true);

  insert into public.task_extension_request
    (id, task_id, requested_by, requested_due_date, previous_due_date, reason, kind, status, approval_task_id)
  values (v_req_id, p_task_id, v_uid, p_new_due_date, v_task.due_date, v_reason, 'approval', 'pending', v_apr_id);

  -- The history lines are written HERE, by the database, not by the browser.
  insert into public.task_event (task_id, event, actor_id, detail)
  values (p_task_id, 'extension_requested', public.effective_actor_uuid(v_uid),
          'Asked to move the due date from ' || v_old || ' to ' || v_new || ' (needs approval). Reason: ' || v_reason);
  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_apr_id, 'created', 'pending', public.effective_actor_uuid(v_uid),
          'approval requested - extension of "' || coalesce(v_task.title, 'a task') || '" to ' || v_new);

  v_alerts := public.task_extension_notify(
    'task_approval_requested', v_req_id, p_task_id, 'warning',
    'Approval needed: ' || v_name || ' asks for more time',
    v_name || ' asks to move "' || coalesce(v_task.title, 'a task') || '" from ' || v_old || ' to ' || v_new
      || '. It stays on the old date until an approver decides.',
    true);

  return jsonb_build_object('ok', true, 'kind', 'approval', 'applied', false, 'status', 'pending',
                            'request_id', v_req_id, 'approval_task_id', v_apr_id, 'approval_alerts', v_alerts);
end;
$$;

create or replace function public.task_extension_decide(p_request_id uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_req   public.task_extension_request%rowtype;
  v_task  public.task%rowtype;
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
  v_actor uuid;
  v_now_status text;
  v_title text;
  v_new   text;
begin
  if v_uid is null then
    raise exception 'Sign in to decide a request.' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'declined') then
    raise exception 'A decision is approved or declined.' using errcode = '22023';
  end if;

  select * into v_req from public.task_extension_request r where r.id = p_request_id;
  if not found then
    raise exception 'That extension request does not exist.' using errcode = 'P0002';
  end if;
  if not public.can_decide_task_extension(v_req.task_id) then
    raise exception 'You are not an approver for this request.' using errcode = '42501';
  end if;
  if v_uid = v_req.requested_by then
    raise exception 'You cannot decide your own request.' using errcode = '42501';
  end if;
  if v_req.kind <> 'approval' then
    raise exception 'This extension was applied without approval; there is nothing to decide.' using errcode = '22023';
  end if;
  if p_decision = 'declined' and v_note is null then
    raise exception 'Say why you are declining.' using errcode = '22023';
  end if;

  -- Someone already decided it: report that (the claimApprovalDecision answer), never an error about the task's NEW state.
  if v_req.status <> 'pending' then
    return jsonb_build_object('ok', true, 'claimed', false, 'status', v_req.status);
  end if;

  select * into v_task from public.task t where t.id = v_req.task_id for update;

  if p_decision = 'approved' then
    -- Checked BEFORE the claim, so a refusal leaves the request pending (the approver can still decline it).
    if not found or v_task.status not in ('pending', 'rework') then
      raise exception 'The task is already closed or waiting for review, so it cannot be extended.' using errcode = '22023';
    end if;
    if v_task.assigned_to is distinct from v_req.requested_by then
      raise exception 'The task has moved to someone else since this was requested. Decline it.' using errcode = '22023';
    end if;
    if v_task.due_date >= v_req.requested_due_date then
      raise exception 'The task is already due on or after the requested date. Decline it.' using errcode = '22023';
    end if;
    if coalesce(v_task.task_type, 'task') not in ('task', 'walkthrough_item', 'mar_check_item') then
      raise exception 'This kind of task has a fixed due date and cannot be extended.' using errcode = '42501';
    end if;
  end if;

  v_actor := public.effective_actor_uuid(v_uid);

  -- Compare-and-set on status = 'pending' (the claimApprovalDecision pattern, done in the database).
  update public.task_extension_request r
     set status = p_decision, resolved_by = v_actor, resolved_at = now(), resolution_note = v_note
   where r.id = p_request_id and r.status = 'pending'
  returning * into v_req;
  if not found then
    select r.status into v_now_status from public.task_extension_request r where r.id = p_request_id;
    return jsonb_build_object('ok', true, 'claimed', false, 'status', v_now_status);
  end if;

  v_title := coalesce(v_task.title, 'a task');
  v_new := to_char(v_req.requested_due_date, 'FMMon FMDD, YYYY');

  perform set_config('app.task_extension_rpc', 'on', true);
  if v_req.status = 'approved' then
    update public.task
       set due_date         = v_req.requested_due_date,
           reminder_stage   = null,
           last_reminder_at = null,
           last_activity_at = now()
     where id = v_req.task_id;
    update public.task
       set status = 'approved', approved_by = v_actor, closed_at = now(), reviewed_at = now(), last_activity_at = now()
     where id = v_req.approval_task_id and status = 'pending';
  else
    update public.task
       set status = 'cancelled', review_note = v_note, closed_at = now(), reviewed_at = now(), last_activity_at = now()
     where id = v_req.approval_task_id and status = 'pending';
  end if;
  perform set_config('app.task_extension_rpc', 'off', true);

  if v_req.status = 'approved' then
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_req.task_id, 'extension_approved', v_actor,
            'Due date moved from ' || to_char(v_req.previous_due_date, 'FMMon FMDD, YYYY') || ' to ' || v_new || '.'
            || case when v_note is not null then ' Note: ' || v_note else '' end);
  else
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_req.task_id, 'extension_declined', v_actor,
            'Extension to ' || v_new || ' declined. Reason: ' || v_note);
  end if;
  if v_req.approval_task_id is not null then
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_req.approval_task_id, case when v_req.status = 'approved' then 'approved' else 'declined' end, 'pending',
            case when v_req.status = 'approved' then 'approved' else 'cancelled' end, v_actor,
            case when v_req.status = 'approved' then 'approval granted' else v_note end);
  end if;

  -- Nobody should keep an actionable "approval needed" alert for a decided request; the requester is told the outcome once.
  update public.system_alert a
     set resolved_at = now(), resolved_by = 'task_extension_decide', resolved_notes = v_req.status
   where a.alert_type = 'task_approval_requested' and a.source_entity_type = 'task_extension_request'
     and a.source_entity_id = v_req.id::text and a.resolved_at is null;
  perform public.task_extension_alert(
    case when v_req.status = 'approved' then 'task_approval_granted' else 'task_approval_declined' end,
    v_req.id, v_req.requested_by, case when v_req.status = 'approved' then 'info' else 'warning' end,
    case when v_req.status = 'approved' then 'Approved: more time on "' || v_title || '"' else 'Declined: more time on "' || v_title || '"' end,
    case when v_req.status = 'approved' then 'Your task is now due ' || v_new || '.'
         else 'Your request for more time was declined and the due date did not change. You may ask again.' end);

  return jsonb_build_object('ok', true, 'claimed', true, 'status', v_req.status,
                            'due_date', case when v_req.status = 'approved' then v_req.requested_due_date else v_task.due_date end);
end;
$$;

revoke all on function public.task_extension_submit(uuid, date, text) from public, anon;
grant execute on function public.task_extension_submit(uuid, date, text) to authenticated;
revoke all on function public.task_extension_decide(uuid, text, text) from public, anon;
grant execute on function public.task_extension_decide(uuid, text, text) to authenticated;
