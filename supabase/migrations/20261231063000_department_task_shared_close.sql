-- Department tasks go to EVERY active holder of the department's role, as
-- shared copies (source_entity_type = 'department_task', one shared
-- source_entity_id per hand-off). When one person's copy is approved (Mark done
-- or reviewer approval), every other still-open copy closes as approved with
-- "Closed automatically - done by <name>", one task_event each, and that copy's
-- open alerts are resolved. Same pattern as the cash-envelope pickup tasks.
--
-- Acts ONLY on source_entity_type = 'department_task'. Writes task, task_event
-- and system_alert only; no money table. SECURITY DEFINER so the sibling close
-- is not filtered by task RLS; PUBLIC and anon revoked.

create unique index if not exists uq_task_department_task_once
  on public.task (source_entity_id, assigned_to)
  where source_entity_type = 'department_task';

create or replace function public.task_close_department_task_siblings()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_closer_id uuid;
  v_name      text;
  v_now       timestamptz := now();
  v_sib       record;
begin
  if new.source_entity_type is distinct from 'department_task'
     or new.source_entity_id is null then
    return null;
  end if;

  v_closer_id := coalesce(auth.uid(), new.assigned_to);
  select nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), '')
    into v_name from public.user_profile up where up.id = v_closer_id;
  if v_name is null then
    select nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), '')
      into v_name from public.user_profile up where up.id = new.assigned_to;
  end if;
  v_name := coalesce(v_name, 'a teammate');

  for v_sib in
    select t.id, t.status
      from public.task t
     where t.source_entity_type = 'department_task'
       and t.source_entity_id = new.source_entity_id
       and t.id <> new.id
       and t.status in ('pending', 'rework', 'submitted')
     for update
  loop
    update public.task t
       set status           = 'approved',
           reviewed_at      = coalesce(t.reviewed_at, v_now),
           closed_at        = coalesce(t.closed_at, v_now),
           last_activity_at = v_now,
           review_note      = 'Closed automatically - done by ' || v_name
     where t.id = v_sib.id
       and t.source_entity_type = 'department_task'
       and t.source_entity_id = new.source_entity_id;

    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_sib.id, 'approved', v_sib.status, 'approved', v_closer_id,
            'Closed automatically - done by ' || v_name);

    update public.system_alert a
       set resolved_at = v_now,
           resolved_by = 'department_task_sibling_close'
     where a.resolved_at is null
       and ((a.source_entity_type = 'task' and a.source_entity_id = v_sib.id::text)
            or a.task_id = v_sib.id);
  end loop;

  return null;
end;
$$;

revoke all on function public.task_close_department_task_siblings() from public, anon;

drop trigger if exists trg_task_close_department_task_siblings on public.task;
create trigger trg_task_close_department_task_siblings
  after update of status on public.task
  for each row
  when (new.source_entity_type = 'department_task'
        and new.status = 'approved'
        and old.status is distinct from 'approved')
  execute function public.task_close_department_task_siblings();
