-- Civil penalty: when the overseer marks "Watch the mail for the civil penalty invoice" done, accounting gets a task to
-- pay it; when accounting marks that pay task done, the penalty is recorded as paid (owner request 2026-12-29).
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
  if new.source_entity_id is null then return new; end if;
  if new.task_type = 'civil_penalty_invoice' then
    update public.facility_visit_civil_penalty
       set status = 'ready_to_pay', invoice_received_at = coalesce(invoice_received_at, now()), updated_at = now()
     where id = new.source_entity_id and status = 'awaiting_invoice';
    if found then perform public.facility_visit_penalty_sync(new.source_entity_id); end if;
  elsif new.task_type = 'civil_penalty_payment' then
    update public.facility_visit_civil_penalty
       set status = 'paid', paid_at = coalesce(paid_at, now()),
           paid_on = coalesce(paid_on, (now() at time zone 'America/Los_Angeles')::date),
           paid_by = coalesce(paid_by, public.effective_actor_uuid(auth.uid())),
           paid_note = coalesce(paid_note, 'Marked done from the task'), updated_at = now()
     where id = new.source_entity_id and status in ('awaiting_invoice', 'ready_to_pay');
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
  when (new.task_type in ('civil_penalty_invoice', 'civil_penalty_payment')
        and new.status = 'approved' and old.status is distinct from 'approved')
  execute function public.facility_visit_penalty_task_done();
