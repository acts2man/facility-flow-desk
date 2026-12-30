-- Civil penalty: when the overseer marks "Watch the mail for the civil penalty invoice" done, accounting gets a task to
-- pay it (owner request 2026-12-29). Paying is recorded on the Civil Penalties page, which closes the pay task.
-- One trigger on task, so this file holds only that change (CLAUDE.md 0A rule 0). The functions it calls are in
-- 20261230161500_visit_type_penalty.sql. Writes facility_visit_civil_penalty and task / task_event only: no payment,
-- check or bank table.

set local lock_timeout = '3s';

create or replace function public.facility_visit_penalty_task_done()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- Only the penalty's OWN mail task moves it on (review 2026-12-29: a forged or re-typed task must do nothing).
  -- The pay task never marks a penalty paid: accounting records that with civil_penalty_mark_paid(), which asks how
  -- it was paid and then closes the pay task itself. task_civil_penalty_guard (20261230161650) refuses a direct
  -- approval of the pay task.
  if new.task_type = 'civil_penalty_invoice' and new.source_entity_type = 'facility_visit_civil_penalty'
     and new.source_entity_id is not null then
    update public.facility_visit_civil_penalty
       set status = 'ready_to_pay', invoice_received_at = coalesce(invoice_received_at, now()), updated_at = now()
     where id = new.source_entity_id and mail_task_id = new.id and status = 'awaiting_invoice';
    if found then perform public.facility_visit_penalty_sync(new.source_entity_id); end if;
  end if;
  return new;
end;
$$;
revoke all on function public.facility_visit_penalty_task_done() from public, anon, authenticated;

drop trigger if exists trg_task_civil_penalty_done on public.task;
create trigger trg_task_civil_penalty_done
  after update of status on public.task
  for each row
  when (new.task_type = 'civil_penalty_invoice'
        and new.status = 'approved' and old.status is distinct from 'approved')
  execute function public.facility_visit_penalty_task_done();
