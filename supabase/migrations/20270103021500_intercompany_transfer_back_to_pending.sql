-- Intercompany Transfers: move an in-transit transfer back to pending.
--
-- Why: a transfer was marked in transit before the money was sent at the bank (the payee bank
-- account had to be added first). The In Transit tab had only Confirm and Cancel, so there was no
-- way back. The screen now has "Back to pending"; this file makes the database side match it.
--
-- 1. intercompany_transfer_check_deposit_sync(): live body (identical to 20261218144100) plus ONE
--    branch: in_transit -> pending reopens the send task that going in transit auto-closed.
--    The "Confirm arrived" task is already cancelled on that move by intercompany_transfer_transit_task().
-- 2. Data: transfer 38840829-db86-4716-95fe-31708ca9ae4c ($1,216.20, LLC-0006 -> LLC-0009) goes back
--    to pending, its started date cleared. No-op unless it is still in transit. It has no invoice and no
--    linked check deposit, and no payment exists for it, so no money record changes.
-- Writes intercompany_transfer, task, task_event and billing_audit_log only.

-- ── 1. reopen the send task on in_transit -> pending ──────────────────────────────────────────────
create or replace function public.intercompany_transfer_check_deposit_sync()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  v_task  uuid;
  v_dep   public.check_deposit%rowtype;
begin
  if new.status is not distinct from old.status then
    return null;
  end if;
  begin
    select id into v_task from public.task
     where task_type = 'intercompany_send' and source_entity_id = new.id
       and status not in ('approved', 'cancelled')
     limit 1;

    if v_task is not null and new.status in ('in_transit', 'confirmed') then
      update public.task
         set status = 'approved', closed_at = now(), reviewed_at = now(),
             review_note = 'Closed automatically: the transfer was marked ' || replace(new.status, '_', ' ') || '.',
             last_activity_at = now(), updated_at = now()
       where id = v_task;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_task, 'approved', 'pending', 'approved', v_actor, 'Transfer marked ' || replace(new.status, '_', ' '));
    elsif v_task is null and old.status = 'in_transit' and new.status = 'pending' then
      -- Back to pending (the money was not sent after all): reopen the send task that
      -- going in transit closed, so the sender sees it again. Only a task this trigger
      -- closed is reopened; a task someone closed another way is left alone.
      select id into v_task from public.task
       where task_type = 'intercompany_send' and source_entity_id = new.id
         and status = 'approved'
         and review_note = 'Closed automatically: the transfer was marked in transit.'
       order by closed_at desc nulls last
       limit 1;
      if v_task is not null then
        update public.task
           set status = 'pending', closed_at = null, reviewed_at = null, review_note = null,
               last_activity_at = now(), updated_at = now()
         where id = v_task;
        insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
        values (v_task, 'reopened', 'approved', 'pending', v_actor, 'Transfer moved back to pending');
      end if;
    elsif v_task is not null and new.status = 'canceled' then
      update public.task
         set status = 'cancelled', closed_at = now(),
             review_note = 'Closed automatically: the transfer was canceled.',
             last_activity_at = now(), updated_at = now()
       where id = v_task;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_task, 'cancelled', 'pending', 'cancelled', v_actor, 'Transfer canceled');
    end if;

    if new.check_deposit_id is not null then
      select * into v_dep from public.check_deposit where id = new.check_deposit_id for update;
      if found and new.status = 'confirmed' and v_dep.status = 'problem' then
        update public.check_deposit
           set status = 'approved', audited_by = v_actor, audited_at = now(),
               audit_note = 'Resolved automatically: the transfer to the right account was confirmed.',
               updated_at = now()
         where id = v_dep.id;
        insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
        values (v_dep.id, 'resolved', v_actor,
                jsonb_build_object('transfer_id', new.id, 'automatic', true,
                                   'note', 'Transfer to the right account confirmed'));
      elsif found and new.status in ('in_transit', 'canceled') then
        insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
        values (v_dep.id, 'transfer_' || new.status, v_actor, jsonb_build_object('transfer_id', new.id));
      end if;
    end if;
  exception when others then
    raise warning 'intercompany_transfer_check_deposit_sync: % (%)', sqlerrm, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function public.intercompany_transfer_check_deposit_sync() from public, anon, authenticated;

-- ── 2. this one transfer back to pending ──────────────────────────────────────────────────────────
with moved as (
  update public.intercompany_transfer
     set status = 'pending', transfer_started_date = null
   where id = '38840829-db86-4716-95fe-31708ca9ae4c'
     and status = 'in_transit'
     and confirmed_payment_id is null
  returning id, resident_id, amount, from_llc_id, to_llc_id
)
insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, notes, performed_by, performed_at)
select resident_id::text, 'IntercompanyTransfer', id::text, 'intercompany_transfer_back_to_pending',
       '$' || to_char(amount, 'FM999,999,990.00') || ' ' || coalesce(from_llc_id, '?') || ' -> ' || to_llc_id
         || ': moved back to pending; the money had not been sent at the bank yet.',
       'System', now()
  from moved;
