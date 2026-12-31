-- Intercompany Transfers: "Waiting for payee".
-- A pending transfer can be marked as waiting for the receiving account to be added to the bank's payee
-- list before it can be sent. Marking it gives accounting one task, due 3 business days later
-- (add_work_days), to go in and complete the transfer. That task IS the transfer's send task
-- (task_type 'intercompany_send'): any open send task for the transfer is cancelled and replaced, so only
-- one person is ever asked to send the same money. Like every send task it closes by itself when the
-- transfer is marked in transit (intercompany_transfer_check_deposit_sync) and cannot be ticked done while
-- the transfer is still pending (task_intercompany_send_guard).
--
-- Who: can_use_billing_money_tables(), the same seats the intercompany_transfer policies allow.
-- New: two nullable columns, one SECURITY DEFINER function (PUBLIC and anon revoked), one BEFORE trigger
-- that clears the mark once the transfer leaves pending. No money record is written.

set local lock_timeout = '3s';

alter table public.intercompany_transfer
  add column if not exists waiting_for_payee_at timestamptz,
  add column if not exists waiting_for_payee_by uuid;

create or replace function public.intercompany_transfer_clear_payee_wait()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if new.status is distinct from 'pending' then
    new.waiting_for_payee_at := null;
    new.waiting_for_payee_by := null;
  end if;
  return new;
end;
$$;
revoke all on function public.intercompany_transfer_clear_payee_wait() from public, anon;

drop trigger if exists trg_intercompany_transfer_clear_payee_wait on public.intercompany_transfer;
create trigger trg_intercompany_transfer_clear_payee_wait
  before update of status on public.intercompany_transfer
  for each row execute function public.intercompany_transfer_clear_payee_wait();

create or replace function public.intercompany_transfer_set_payee_wait(p_id uuid, p_waiting boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_t        public.intercompany_transfer%rowtype;
  v_actor    uuid := public.effective_actor_uuid(auth.uid());
  v_today    date := (now() at time zone 'America/Los_Angeles')::date;
  v_due      date;
  v_assignee uuid;
  v_old      uuid;
  v_task     uuid;
  v_from     text;
  v_to       text;
  v_from4    text;
  v_to4      text;
begin
  if not public.can_use_billing_money_tables() then
    raise exception 'Not allowed to change intercompany transfers.' using errcode = '42501';
  end if;

  select * into v_t from public.intercompany_transfer where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Transfer not found.');
  end if;
  if v_t.status <> 'pending' then
    return jsonb_build_object('ok', false, 'error', 'Only a pending transfer can wait for a payee.');
  end if;

  if not coalesce(p_waiting, true) then
    update public.intercompany_transfer
       set waiting_for_payee_at = null, waiting_for_payee_by = null
     where id = p_id;
    return jsonb_build_object('ok', true, 'waiting', false);
  end if;

  if v_t.waiting_for_payee_at is not null then
    select id into v_task from public.task
     where task_type = 'intercompany_send' and source_entity_id = p_id
       and status not in ('approved', 'cancelled')
     limit 1;
    return jsonb_build_object('ok', true, 'waiting', true, 'already', true, 'task_id', v_task);
  end if;

  update public.intercompany_transfer
     set waiting_for_payee_at = now(), waiting_for_payee_by = v_actor
   where id = p_id;

  v_due := public.add_work_days(v_today, 3);
  v_assignee := public.intercompany_transit_assignee();

  -- One send task per transfer: retire any open one first.
  select id into v_old from public.task
   where task_type = 'intercompany_send' and source_entity_id = p_id
     and status not in ('approved', 'cancelled')
   limit 1;
  if v_old is not null then
    update public.task
       set status = 'cancelled', closed_at = now(),
           review_note = 'Closed automatically: replaced by the waiting-for-payee task to accounting.',
           last_activity_at = now(), updated_at = now()
     where id = v_old;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_old, 'cancelled', 'pending', 'cancelled', v_actor, 'Replaced: transfer is waiting for the payee to be added');
  end if;

  if v_assignee is null then
    return jsonb_build_object('ok', true, 'waiting', true, 'task_id', null,
                              'warning', 'No active accounting manager to give the task to.');
  end if;

  select coalesce(name, v_t.from_llc_id) into v_from from public.llc where llc_id = v_t.from_llc_id;
  select coalesce(name, v_t.to_llc_id) into v_to from public.llc where llc_id = v_t.to_llc_id;
  select last_four into v_from4 from public.bank_account where id = v_t.from_bank_account_id;
  select last_four into v_to4 from public.bank_account where id = v_t.to_bank_account_id;

  insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                           assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                           department, last_activity_at)
  values (
    'Complete intercompany transfer once payee is added: ' || '$' || to_char(coalesce(v_t.amount, 0), 'FM999,999,990.00'),
    'This transfer is waiting for the receiving account to be added to the bank''s payee list.'
      || E'\nAmount: $' || to_char(coalesce(v_t.amount, 0), 'FM999,999,990.00')
      || E'\nFrom: ' || coalesce(v_from, v_t.from_llc_id, 'not set') || coalesce(' ...' || v_from4, '')
      || E'\nTo: ' || coalesce(v_to, v_t.to_llc_id, 'not set') || coalesce(' ...' || v_to4, '')
      || coalesce(E'\nReference: ' || nullif(btrim(v_t.reference), ''), '')
      || E'\nCheck the payee is set up, send the transfer at the bank, then on Intercompany Transfers press '
      || 'Transfer on it and enter the date you sent it and the date it should arrive.'
      || E'\nOpen: /intercompany-transfers',
    'The transfer is marked in transit on Intercompany Transfers. This task closes by itself when it is.',
    v_due, 'normal', 'auto', 'intercompany_send',
    v_assignee, coalesce(v_actor, v_assignee), v_assignee, 'pending', 'intercompany_transfer', p_id,
    'accounting', now()
  )
  returning id into v_task;

  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (v_task, 'created', null, 'pending', v_actor, 'Created when the transfer was marked waiting for the payee');

  insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, notes, performed_by, performed_by_id, performed_at)
  values (v_t.resident_id::text, 'IntercompanyTransfer', p_id::text, 'intercompany_transfer_waiting_for_payee',
          '$' || to_char(coalesce(v_t.amount, 0), 'FM999,999,990.00') || ' ' || coalesce(v_t.from_llc_id, '?') || ' -> '
            || v_t.to_llc_id || ': waiting for payee; accounting task due ' || v_due || '.',
          'System', v_actor, now());

  return jsonb_build_object('ok', true, 'waiting', true, 'task_id', v_task, 'due', v_due);
end;
$$;
revoke all on function public.intercompany_transfer_set_payee_wait(uuid, boolean) from public, anon;
grant execute on function public.intercompany_transfer_set_payee_wait(uuid, boolean) to authenticated, service_role;
