-- Large-item repairs get 30 days before they are overdue (owner rule, Dec 2026 meeting: was 7).
-- maintenance_set_repair_plan already stamped large_due = today + 30 but left the repair task's own due_date alone, so the task still
-- went overdue (and escalated) on day 7. Now flagging a repair as a large item moves the task due date out to large_due when that is later.
-- Live body of the function + one block. SECURITY DEFINER, so the walkthrough_item due-date guard (which only refuses signed-in callers) passes;
-- task_due_date_guard leaves walkthrough_item tasks alone, so original_due_date is not stamped and lateness is not scored against day 7.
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
  -- NEW: a large item is not overdue until its 30 days are up.
  if v_due is not null and (t.due_date is null or t.due_date < v_due) then
    update public.task set due_date = v_due, reminder_stage = null, last_reminder_at = null where id = p_task_id;
  end if;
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
