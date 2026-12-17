-- Licensing deadline / target-date tasks can be ticked done (owner decision 2026-12-17).
-- Before: such a task closed only when its date was cleared, or the item was resolved or removed.
-- Now: its assignee (or an Executive Director / App Manager) marks it done through
-- licensing_task_mark_done(). A done task stays done while the item's date is unchanged
-- (licensing_sync_item_tasks no longer opens a duplicate); a CHANGED date opens a new task,
-- exactly as it already did after a cancel. The rolling review task cannot be ticked done.

create or replace function public.licensing_sync_item_tasks(p_item_id uuid)
returns void
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_item     public.licensing_item;
  v_actor    uuid := public.effective_actor_uuid(auth.uid());
  v_assignee uuid;
  v_open     boolean;
  v_name     text;
  r          record;
  v_title    text;
  v_status   text;
  v_old_due  date;
  v_old_to   uuid;
  v_new_task uuid;
  v_n        int;
begin
  select * into v_item from public.licensing_item where id = p_item_id;
  if not found then
    return;
  end if;
  v_assignee := v_item.responsible_user_id;
  v_open := v_item.resolved_on is null and v_item.deleted_at is null;
  if v_assignee is not null then
    select coalesce(nullif(btrim(up.display_name), ''), nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''), up.email)
      into v_name from public.user_profile up where up.id = v_assignee;
  end if;

  -- a) the rolling review task: only its assignee changes (due date, cadence
  --    and "stays open until resolved or removed" are untouched).
  if v_open and v_item.task_id is not null then
    update public.task
       set assigned_to      = v_assignee,
           assigned_by      = case when v_assignee is null then null else v_actor end,
           last_activity_at = now()
     where id = v_item.task_id
       and status in ('pending', 'rework')
       and assigned_to is distinct from v_assignee;
    get diagnostics v_n = row_count;
    if v_n > 0 then
      insert into public.task_event (task_id, event, actor_id, detail)
      values (v_item.task_id, 'reassigned', auth.uid(),
              case when v_assignee is null then 'Review task is shared again (no responsible person)'
                   else 'Review task assigned to ' || coalesce(v_name, 'the responsible person') end);
    end if;
  end if;

  -- b) the one-off dated tasks.
  for r in
    select * from (values
      ('deadline', v_item.next_deadline_date, v_item.deadline_task_id, ' - deadline',    'deadline'),
      ('target',   v_item.target_date,        v_item.target_task_id,   ' - target date', 'target date')
    ) as t(k, d, tid, suffix, human)
  loop
    v_title := v_item.nickname || r.suffix;
    v_status := null;
    if r.tid is not null then
      select t.status, t.due_date, t.assigned_to into v_status, v_old_due, v_old_to from public.task t where t.id = r.tid;
    end if;

    if v_open and v_assignee is not null and r.d is not null then
      if v_status in ('pending', 'rework') then
        -- the same task follows the date and the person
        if v_old_due is distinct from r.d or v_old_to is distinct from v_assignee then
          update public.task
             set due_date = r.d, assigned_to = v_assignee, assigned_by = v_actor,
                 reminder_stage = null, last_reminder_at = null, escalated_at = null,
                 last_activity_at = now()
           where id = r.tid;
          if v_old_due is distinct from r.d then
            insert into public.task_event (task_id, event, actor_id, detail)
            values (r.tid, 'edited', auth.uid(), format('The %s moved to %s', r.human, to_char(r.d, 'Mon DD, YYYY')));
          end if;
          if v_old_to is distinct from v_assignee then
            insert into public.task_event (task_id, event, actor_id, detail)
            values (r.tid, 'reassigned', auth.uid(), 'Assigned to ' || coalesce(v_name, 'the responsible person'));
          end if;
        end if;
      elsif v_status = 'approved' and v_old_due is not distinct from r.d then
        -- ticked done by the person: it stays done until the date changes
        null;
      else
        -- none yet, or the old one was closed: a new one (the old stays as history)
        insert into public.task (
          title, task_type, source, source_entity_type, source_entity_id,
          status, priority, due_date, assigned_to, assigned_by, acceptance_criteria, last_activity_at
        ) values (
          v_title, 'licensing_item', 'manual', 'licensing_item', v_item.id,
          'pending', 'normal', r.d, v_assignee, v_actor,
          format('Be ready for the %s on this licensing item. Mark it done when it is finished. It also closes when the date is cleared, or when the item is resolved or removed (Licensing).', r.human),
          now()
        )
        returning id into v_new_task;
        insert into public.task_event (task_id, event, actor_id, detail)
        values (v_new_task, 'created', auth.uid(),
                format('Licensing %s task created for %s, due %s', r.human, coalesce(v_name, 'the responsible person'), to_char(r.d, 'Mon DD, YYYY')));
        if r.k = 'deadline' then
          update public.licensing_item set deadline_task_id = v_new_task where id = v_item.id;
        else
          update public.licensing_item set target_task_id = v_new_task where id = v_item.id;
        end if;
      end if;
    elsif v_status in ('pending', 'rework') then
      -- date cleared, person removed, or the item is closed: cancel it
      update public.task
         set status = 'cancelled', closed_at = coalesce(closed_at, now()), snoozed_until = null, last_activity_at = now()
       where id = r.tid;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (r.tid, 'cancelled', v_status, 'cancelled', auth.uid(),
              case when r.d is null then format('The %s was cleared', r.human)
                   when v_assignee is null then 'No responsible person'
                   else 'Item closed' end);
    end if;
  end loop;
end;
$$;
revoke all on function public.licensing_sync_item_tasks(uuid) from public, anon;
grant execute on function public.licensing_sync_item_tasks(uuid) to authenticated;

create or replace function public.licensing_task_mark_done(p_task_id uuid)
returns public.task
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_task public.task;
  v_item public.licensing_item;
begin
  if not public.is_licensing_access() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  select * into v_task from public.task where id = p_task_id and task_type = 'licensing_item' for update;
  if not found then
    raise exception 'Task not found.' using errcode = 'P0002';
  end if;
  select * into v_item from public.licensing_item
   where deadline_task_id = p_task_id or target_task_id = p_task_id;
  if not found then
    raise exception 'Only a deadline or target-date task can be marked done. The review task stays open until the item is resolved or removed.'
      using errcode = '22023';
  end if;
  if v_task.assigned_to is distinct from auth.uid() and not public.is_licensing_admin() then
    raise exception 'Only the person it is assigned to can mark this done.' using errcode = '42501';
  end if;
  if v_task.status not in ('pending', 'rework') then
    raise exception 'This task is already closed.' using errcode = '22023';
  end if;

  perform set_config('app.licensing_item_rpc', 'on', true);
  update public.task
     set status = 'approved',
         reviewed_at = coalesce(reviewed_at, now()),
         closed_at = coalesce(closed_at, now()),
         snoozed_until = null,
         last_activity_at = now()
   where id = p_task_id
  returning * into v_task;
  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (p_task_id, 'approved', 'pending', 'approved', auth.uid(), 'Marked done');
  perform set_config('app.licensing_item_rpc', 'off', true);
  return v_task;
end;
$$;
revoke all on function public.licensing_task_mark_done(uuid) from public, anon;
grant execute on function public.licensing_task_mark_done(uuid) to authenticated;

notify pgrst, 'reload schema';
