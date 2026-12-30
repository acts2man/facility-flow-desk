-- Civil penalty tasks are made and closed by the penalty functions only (independent review 2026-12-29).
-- Without this, a signed-in login could INSERT a civil_penalty_* task that points at a penalty, or re-type its own task,
-- and the task trigger would move the penalty on. Same pattern as task_walkthrough_makeup_guard: the penalty functions
-- run as the owner (as do scheduled jobs and the service role), so only a direct signed-in statement is held to it.
--   civil_penalty_invoice (the overseer's "watch the mail" task): no insert or delete; its type, link, title,
--     description and acceptance text cannot change; marking it done is the normal way to say the invoice arrived.
--   civil_penalty_payment (accounting's pay task): the same, and its status cannot be changed directly at all: Mark paid
--     on the Civil Penalties page (civil_penalty_mark_paid, accounting seats only) records how it was paid and closes it.
--   Reassigning, snoozing and commenting stay as for any task.
-- One trigger on task, so this file holds only that change (CLAUDE.md 0A rule 0).

set local lock_timeout = '3s';

create or replace function public.task_civil_penalty_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    if new.task_type is distinct from 'civil_penalty_invoice' and new.task_type is distinct from 'civil_penalty_payment' then return new; end if;
  elsif tg_op = 'DELETE' then
    if old.task_type is distinct from 'civil_penalty_invoice' and old.task_type is distinct from 'civil_penalty_payment' then return old; end if;
  else
    if old.task_type is distinct from 'civil_penalty_invoice' and old.task_type is distinct from 'civil_penalty_payment'
       and new.task_type is distinct from 'civil_penalty_invoice' and new.task_type is distinct from 'civil_penalty_payment' then
      return new;
    end if;
  end if;
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'Civil penalty tasks are made and removed by the civil penalty on the visit only.' using errcode = '42501';
  end if;
  if new.task_type is distinct from old.task_type
     or new.source_entity_type is distinct from old.source_entity_type or new.source_entity_id is distinct from old.source_entity_id
     or new.title is distinct from old.title or new.description is distinct from old.description
     or new.acceptance_criteria is distinct from old.acceptance_criteria or new.facility_id is distinct from old.facility_id then
    raise exception 'A civil penalty task follows its penalty. Change the penalty on the visit instead.' using errcode = '42501';
  end if;
  if old.task_type = 'civil_penalty_payment' and new.status is distinct from old.status then
    raise exception 'Record the payment with Mark paid on the Civil Penalties page (Payroll). That closes this task.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.task_civil_penalty_guard() from public, anon;

drop trigger if exists task_civil_penalty_guard on public.task;
create trigger task_civil_penalty_guard
  before insert or update or delete on public.task
  for each row execute function public.task_civil_penalty_guard();
