-- Repair plan: a Maintenance member can flag a repair as a LARGE ITEM (needs a specialized delivery vehicle; the deadline is 30 days from the
-- day it is flagged) and say whether to FIX it or BUY NEW. Buy new opens one follow-up "buy" task for the same person.
-- The repair task's own due date and guards are NOT touched: the large-item deadline is shown beside the repair and on the buy task.
-- Who may set it: Maintenance members and leadership (same people as the repair queue). Writes only overseer_repair_state, task, task_event.
alter table public.overseer_repair_state
  add column if not exists large_item boolean not null default false,
  add column if not exists large_due date,
  add column if not exists plan text check (plan in ('fix', 'buy_new')),
  add column if not exists plan_note text,
  add column if not exists purchase_task_id uuid references public.task(id) on delete set null;

create or replace function public.maintenance_set_repair_plan(p_task_id uuid, p_large boolean, p_plan text, p_note text default null)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  t public.task; s public.overseer_repair_state; v_label text; v_home text; v_today date := public.overseer__today();
  v_due date; v_buy uuid;
begin
  if not (public.overseer__is_member() or public.overseer__is_leadership()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_plan is not null and p_plan not in ('fix', 'buy_new') then
    return jsonb_build_object('ok', false, 'error', 'Choose fix or buy new.');
  end if;
  select * into s from public.overseer_repair_state where task_id = p_task_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That repair was not found.'); end if;
  select * into t from public.task where id = p_task_id;
  if t.status not in ('pending', 'rework', 'submitted') then return jsonb_build_object('ok', false, 'error', 'That repair is already closed.'); end if;
  if not public.maintenance_review_scope_ok(t.facility_id) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  v_due := case when coalesce(p_large, false) then coalesce(s.large_due, v_today + 30) else null end;
  update public.overseer_repair_state
     set large_item = coalesce(p_large, false), large_due = v_due, plan = p_plan, plan_note = nullif(btrim(coalesce(p_note, '')), '')
   where task_id = p_task_id returning * into s;
  if p_plan = 'buy_new' and s.purchase_task_id is null then
    select i.label, f.home_number into v_label, v_home
      from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
      left join public.facility f on f.id = t.facility_id where a.id = s.answer_id;
    insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status, facility_id)
    values ('task', 'Buy new: ' || coalesce(v_label, 'repair item') || ' - Home ' || coalesce(v_home, ''),
            'The repair was judged cheaper or better to replace than fix.' || coalesce(' Note: ' || s.plan_note, ''),
            'The replacement is bought and the repair task is updated.',
            coalesce(v_due, v_today + 7), coalesce(t.assigned_to, auth.uid()), public.effective_actor_uuid(auth.uid()), 'normal', 'auto', 'pending', t.facility_id)
    returning id into v_buy;
    update public.overseer_repair_state set purchase_task_id = v_buy where task_id = p_task_id;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_buy, 'created', 'pending', public.effective_actor_uuid(auth.uid()), 'Buy new, from a repair');
  end if;
  insert into public.task_event (task_id, event, actor_id, detail)
  values (p_task_id, 'repair_plan', public.effective_actor_uuid(auth.uid()),
          'Plan: ' || coalesce(p_plan, 'not set') || case when coalesce(p_large, false) then '; large item, due ' || v_due::text else '' end);
  return jsonb_build_object('ok', true, 'large_item', s.large_item, 'large_due', s.large_due, 'plan', s.plan);
end $fn$;

revoke all on function public.maintenance_set_repair_plan(uuid, boolean, text, text) from public, anon;
grant execute on function public.maintenance_set_repair_plan(uuid, boolean, text, text) to authenticated, service_role;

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
      'question_asked_at', qs.asked_at, 'question_answered_at', qs.answered_at,
      'large_item', s.large_item, 'large_due', s.large_due, 'plan', s.plan, 'plan_note', s.plan_note, 'purchase_task_id', s.purchase_task_id)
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
    where public.maintenance_review_scope_ok(t.facility_id)
      and (p_status = 'all' or (p_status = 'open' and t.status in ('pending', 'rework', 'submitted'))
           or (p_status = 'closed' and t.status in ('approved', 'cancelled')))), '[]'::jsonb));
end $$;

create or replace function public.home_repairs_read(p_facility_id uuid, p_status text default 'open')
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_status not in ('open', 'closed', 'all') then
    return jsonb_build_object('ok', false, 'error', 'Use open, closed or all.');
  end if;
  return jsonb_build_object('ok', true, 'repairs', coalesce((
    select jsonb_agg(jsonb_build_object(
      'task_id', t.id, 'item_label', i.label, 'note', a.note, 'due_date', t.due_date, 'urgent', a.urgent,
      'status', t.status, 'created_at', t.created_at,
      'assigned_name', btrim(coalesce(au.first_name, '') || ' ' || coalesce(au.last_name, '')),
      'on_it_at', s.on_it_at,
      'on_it_by_name', btrim(coalesce(ou.first_name, '') || ' ' || coalesce(ou.last_name, '')),
      'photo_count', cardinality(a.photo_paths) + case when s.closed_photo_path is null then 0 else 1 end,
      'large_item', s.large_item, 'large_due', s.large_due, 'plan', s.plan, 'plan_note', s.plan_note,
      'last_message', lc.body, 'last_message_at', lc.created_at, 'last_message_by', lc.author_name)
      order by a.urgent desc, t.due_date, t.created_at)
    from public.overseer_repair_state s
    join public.task t on t.id = s.task_id
    join public.walkthrough_answer a on a.id = s.answer_id
    join public.walkthrough_item i on i.id = a.item_id
    left join public.user_profile au on au.id = t.assigned_to
    left join public.user_profile ou on ou.id = s.on_it_by
    left join lateral (
      select c.body, c.created_at, btrim(coalesce(cu.first_name, '') || ' ' || coalesce(cu.last_name, '')) as author_name
        from public.task_comment c left join public.user_profile cu on cu.id = c.author_id
       where c.task_id = t.id order by c.created_at desc limit 1) lc on true
    where t.facility_id = p_facility_id
      and (p_status = 'all'
           or (p_status = 'open' and t.status in ('pending', 'rework', 'submitted'))
           or (p_status = 'closed' and t.status in ('approved', 'cancelled')))), '[]'::jsonb));
end
$fn$;


revoke all on function public.maintenance_repair_list(text) from public, anon;
grant execute on function public.maintenance_repair_list(text) to authenticated, service_role;
revoke all on function public.home_repairs_read(uuid, text) from public, anon;
grant execute on function public.home_repairs_read(uuid, text) to authenticated, service_role;
