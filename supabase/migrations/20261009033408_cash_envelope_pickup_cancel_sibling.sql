-- Cash-envelope pickup tasks: CANCELLING one copy now also cancels the other.
--
-- Replaces the sibling trigger from 20261008143144_cash_envelope_pickup_tasks
-- (that file is left as applied). The trigger now fires when a
-- task_type = 'cash_envelope_pickup' row moves to 'approved' OR 'cancelled'
-- from any other status:
--
--   approved  → unchanged: every still-open copy for the same check goes to
--               'approved', review_note "Closed automatically - picked up by
--               <name>", one task_event row, its open system_alert resolved.
--   cancelled → every still-open copy for the same check goes to 'cancelled',
--               review_note "Closed automatically - cancelled by <name>", one
--               task_event row, its open system_alert resolved.
--
-- "Still open" = pending / submitted / rework. A copy that is already
-- 'approved' or 'cancelled' is never touched, so a cancel can never overwrite
-- a completed pickup. <name> is the signed-in user (auth.uid()) who made the
-- change, falling back to the changed copy's assignee.
--
-- No loop: the copy this closes re-fires the trigger, but by then every copy
-- is closed, so the second pass finds nothing open and stops.
--
-- SECURITY DEFINER so the sibling close is not filtered by task RLS when the
-- person closing their copy cannot see the other one. Fixed search_path;
-- every table is schema-qualified. Acts ONLY on task_type =
-- 'cash_envelope_pickup' rows with the same source_entity_id. No money table
-- is read or written.

create or replace function public.task_close_cash_envelope_siblings()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_closer_id uuid;
  v_name      text;
  v_now       timestamptz := now();
  v_verb      text;
  v_note      text;
  v_sib       record;
begin
  -- Defensive: the trigger's WHEN clause already restricts this, but the
  -- function must never act on another task type even if re-attached.
  if new.task_type is distinct from 'cash_envelope_pickup'
     or new.source_entity_id is null
     or new.status not in ('approved', 'cancelled') then
    return null;
  end if;

  -- Who closed their copy: the signed-in user, else the copy's assignee.
  v_closer_id := coalesce(auth.uid(), new.assigned_to);

  select nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), '')
    into v_name
    from public.user_profile up
   where up.id = v_closer_id;

  if v_name is null then
    select nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), '')
      into v_name
      from public.user_profile up
     where up.id = new.assigned_to;
  end if;

  v_name := coalesce(v_name, 'the other assignee');
  v_verb := case when new.status = 'approved' then 'picked up' else 'cancelled' end;
  v_note := 'Closed automatically - ' || v_verb || ' by ' || v_name;

  for v_sib in
    select t.id, t.status
      from public.task t
     where t.task_type = 'cash_envelope_pickup'
       and t.source_entity_id = new.source_entity_id
       and t.id <> new.id
       and t.status in ('pending', 'rework', 'submitted')
     for update
  loop
    if new.status = 'approved' then
      update public.task t
         set status           = 'approved',
             reviewed_at      = coalesce(t.reviewed_at, v_now),
             closed_at        = coalesce(t.closed_at, v_now),
             last_activity_at = v_now,
             review_note      = v_note
       where t.id = v_sib.id
         and t.task_type = 'cash_envelope_pickup'
         and t.source_entity_id = new.source_entity_id;
    else
      update public.task t
         set status           = 'cancelled',
             closed_at        = coalesce(t.closed_at, v_now),
             last_activity_at = v_now,
             review_note      = v_note
       where t.id = v_sib.id
         and t.task_type = 'cash_envelope_pickup'
         and t.source_entity_id = new.source_entity_id;
    end if;

    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_sib.id, new.status, v_sib.status, new.status, v_closer_id, v_note);

    update public.system_alert a
       set resolved_at = v_now,
           resolved_by = 'cash_envelope_pickup_sibling_close'
     where a.resolved_at is null
       and ((a.source_entity_type = 'task' and a.source_entity_id = v_sib.id::text)
            or a.task_id = v_sib.id);
  end loop;

  return null;
end;
$$;

drop trigger if exists trg_task_close_cash_envelope_siblings on public.task;
create trigger trg_task_close_cash_envelope_siblings
  after update of status on public.task
  for each row
  when (new.task_type = 'cash_envelope_pickup'
        and new.status in ('approved', 'cancelled')
        and old.status is distinct from new.status)
  execute function public.task_close_cash_envelope_siblings();
