-- Cash-envelope pickup tasks (task_type = 'cash_envelope_pickup').
--
-- When a payment is posted (or edited) as "Cash — not deposited" with custody
-- "Placed in envelope for pickup later (MJ)", the frontend
-- (src/lib/cashEnvelopePickup.js) creates ONE task each for Mark LaBella and
-- Javier Castro in a single INSERT statement, keyed to the check:
--   source_entity_type = 'check_group'         source_entity_id = check_group_id
--   source_entity_type = 'accounting_payment'  source_entity_id = payment id
--                                              (a single-row check has no group)
--
-- This migration adds the two database pieces:
--
--   1. A partial UNIQUE index on (source_entity_id, assigned_to) for this task
--      type, so a retry or a double click can never produce a second task for
--      the same check and person. It covers closed tasks too: once a check has
--      had its pickup tasks, switching the payment away from the envelope and
--      back creates nothing new.
--
--   2. An AFTER UPDATE trigger: when one person's copy moves to 'approved'
--      (Mark done), every OTHER still-open copy for the same check is closed as
--      'approved' with review_note "Closed automatically - picked up by <name>",
--      a task_event row is written, and that copy's open system_alert rows are
--      resolved. It acts ONLY on task_type = 'cash_envelope_pickup' rows with
--      the same source_entity_id. It cannot loop: the copy it closes re-fires
--      the trigger, but by then every copy is already 'approved', so the second
--      pass finds nothing open and stops.
--
-- SECURITY DEFINER so the sibling close is not silently filtered by task RLS
-- (can_see_task) when the person closing their copy cannot see the other one.
-- Fixed search_path; every table is schema-qualified.
--
-- No money table is read or written here.

create unique index if not exists uq_task_cash_envelope_pickup_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'cash_envelope_pickup';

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
  v_sib       record;
begin
  -- Defensive: the trigger's WHEN clause already restricts this, but the
  -- function must never act on another task type even if re-attached.
  if new.task_type is distinct from 'cash_envelope_pickup'
     or new.source_entity_id is null then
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

  for v_sib in
    select t.id, t.status
      from public.task t
     where t.task_type = 'cash_envelope_pickup'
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
           review_note      = 'Closed automatically - picked up by ' || v_name
     where t.id = v_sib.id
       and t.task_type = 'cash_envelope_pickup'
       and t.source_entity_id = new.source_entity_id;

    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_sib.id, 'approved', v_sib.status, 'approved', v_closer_id,
            'Closed automatically - picked up by ' || v_name);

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
        and new.status = 'approved'
        and old.status is distinct from 'approved')
  execute function public.task_close_cash_envelope_siblings();
