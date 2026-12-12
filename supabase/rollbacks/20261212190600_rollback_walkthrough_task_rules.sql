-- Rollback for 20261212190600_walkthrough_task_rules. Outside supabase/migrations on purpose.
-- Restores the four replaced functions to their exact #1450 / reassign-and-ask text, drops the new functions, removes the switch row and the
-- inactive cron job, and closes any open alert the sweep raised (it never deletes one). Re-runnable.

do $$
begin
  if to_regclass('cron.job') is not null then
    if exists (select 1 from cron.job where jobname = 'walkthrough-task-escalation-daily') then
      perform cron.unschedule('walkthrough-task-escalation-daily');
    end if;
  end if;
end $$;

create or replace function public.task_walkthrough_item_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.task_type is distinct from 'walkthrough_item' then return new; end if;
  elsif tg_op = 'DELETE' then
    if old.task_type is distinct from 'walkthrough_item' then return old; end if;
  else
    if old.task_type is distinct from 'walkthrough_item' and new.task_type is distinct from 'walkthrough_item' then return new; end if;
  end if;
  -- the walkthrough functions run as the owner; so do the scheduled jobs and service role
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'Walkthrough tasks are created and removed by the walkthrough only.' using errcode = '42501';
  end if;
  if new.task_type is distinct from old.task_type or new.facility_id is distinct from old.facility_id
     or new.due_date is distinct from old.due_date or new.assigned_to is distinct from old.assigned_to
     or new.reviewer_id is distinct from old.reviewer_id or new.title is distinct from old.title
     or new.source_entity_id is distinct from old.source_entity_id or new.priority is distinct from old.priority then
    raise exception 'The owner, due date and details of a walkthrough task cannot be changed here.' using errcode = '42501';
  end if;
  if auth.uid() is distinct from old.assigned_to then
    raise exception 'You can see this task but not change it.' using errcode = '42501';
  end if;
  -- proof flow: while the switch is on, a repair is finished only through proof photos + submit + review
  if new.status is distinct from old.status and new.status in ('approved', 'submitted')
     and public.maintenance_proof_blocks_direct_status(old.id) then
    raise exception 'Add proof photos and submit this repair for review. A team lead approves it.' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.maintenance_proof_submit(p_task_id uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.task; v_home text; v_title text;
begin
  if auth.uid() is null then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if not public.maintenance_proof__on() then return jsonb_build_object('ok', false, 'error', 'Proof photos are not turned on yet.'); end if;
  select * into t from public.task where id = p_task_id and assigned_to = auth.uid() for update;
  if not found or not public.maintenance_proof__is_repair(p_task_id) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if t.status not in ('pending', 'rework') then return jsonb_build_object('ok', false, 'error', 'This repair is not open.'); end if;
  if not exists (select 1 from public.maintenance_proof_photo where task_id = p_task_id) then
    return jsonb_build_object('ok', false, 'error', 'Add at least one proof photo first.');
  end if;
  update public.task set status = 'submitted', submitted_at = now(), first_submitted_at = coalesce(first_submitted_at, now()),
         last_activity_at = now(), updated_at = now() where id = p_task_id;
  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (p_task_id, 'submitted', t.status, 'submitted', public.effective_actor_uuid(auth.uid()), 'Proof photos submitted for review');
  if nullif(btrim(p_note), '') is not null then
    insert into public.task_comment (task_id, author_id, body, kind, created_at) values (p_task_id, auth.uid(), btrim(p_note), 'comment', clock_timestamp());
  end if;
  select f.home_number into v_home from public.facility f where f.id = t.facility_id;
  -- one heads-up for the team leads; no note or photo text (system_alert is readable by every signed-in login)
  insert into public.system_alert (alert_type, alert_domain, severity, assigned_role, notify_roles, facility_id, triggered_at, context_key,
     title, description, action_url, source_entity_type, source_entity_id, triggered_by_action, escalation_status, promotable)
  values ('maintenance_proof_submitted', 'walkthrough', 'info', 'compliance_manager', array['compliance_manager'], t.facility_id, now(),
     'maintenance_proof_submitted:' || p_task_id || ':' || (select count(*) from public.maintenance_proof_review where task_id = p_task_id),
     'Repair proof waiting for approval at home #' || coalesce(v_home, '?'), 'Open Care Homes, Today tab, Repairs, to review the photos.',
     '/tasks?task=' || p_task_id::text, 'task', p_task_id::text, 'maintenance_proof_submit', 'none', false)
  on conflict do nothing;
  return jsonb_build_object('ok', true);
end $$;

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

create or replace function public.maintenance_proof_review_queue() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if not public.maintenance_proof__on() then return jsonb_build_object('ok', true, 'enabled', false, 'repairs', '[]'::jsonb); end if;
  return jsonb_build_object('ok', true, 'enabled', true, 'repairs', coalesce((
    select jsonb_agg(jsonb_build_object('task_id', t.id, 'home_number', f.home_number, 'home_name', regexp_replace(f.name, '^#\d+\s*', ''),
      'item_label', i.label, 'note', a.note, 'urgent', a.urgent, 'submitted_at', t.submitted_at,
      'assigned_name', btrim(coalesce(au.first_name, '') || ' ' || coalesce(au.last_name, '')), 'photo_count',
      (select count(*) from public.maintenance_proof_photo p where p.task_id = t.id)) order by a.urgent desc, t.submitted_at)
    from public.task t
    join public.walkthrough_answer a on a.task_id = t.id
    join public.walkthrough_item i on i.id = a.item_id and i.category = 'maintenance'
    left join public.facility f on f.id = t.facility_id
    left join public.user_profile au on au.id = t.assigned_to
    where t.task_type = 'walkthrough_item' and t.status = 'submitted' and public.maintenance_proof__can_review(t.id)), '[]'::jsonb));
end $$;

update public.system_alert set resolved_at = now(), resolved_by = 'rollback_walkthrough_task_rules', resolved_notes = 'The escalation sweep was rolled back.', updated_at = now()
 where resolved_at is null and triggered_by_action = 'walkthrough_task_escalation_sweep';

create or replace function public.resolve_alert_tasks()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_closed integer := 0;
begin
  update public.task t
     set status           = 'cancelled',
         closed_at        = now(),
         review_note      = coalesce(
                              nullif(trim(a.resolved_notes), ''),
                              'Closed automatically: the system alert that raised this task was resolved.'),
         last_activity_at = now(),
         updated_at       = now()
    from public.system_alert a
   where a.task_id = t.id
     and a.resolved_at is not null
     and t.status not in ('approved', 'cancelled')
     and t.task_type is distinct from 'recurring_task';

  get diagnostics v_closed = row_count;
  return v_closed;
end;
$function$;

drop function if exists public.walkthrough_task_escalation_sweep(boolean, date);
drop function if exists public.walkthrough_task_cancel(uuid, text);
drop function if exists public.maintenance_review_scope_ok(uuid);
drop function if exists public.repair_review_url(uuid, uuid);
drop function if exists public.walkthrough_escalation__on();
delete from public.overseer_rule where key = 'walkthrough_escalation_enabled';

notify pgrst, 'reload schema';
