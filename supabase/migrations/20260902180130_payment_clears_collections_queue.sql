-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- When money posts, the case should leave the queue the same day, not tomorrow.
--
-- ⚠️ THIS WRITES NO collection_effort. A payment arriving is not a contact the
-- accountant made. Logging one would put work on the performance scoreboard
-- that nobody did — a payee service sending its monthly cheque is not a
-- collections win, and counting it as one makes the whole scoreboard fiction.
-- The case moves; the credit does not.
create or replace function payment_clears_collections_queue()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_case record; v_open numeric;
begin
  if coalesce(new.is_soft_deleted,false) then return new; end if;

  for v_case in
    select cc.id, cc.resident_id, cc.payer_alias_id
    from collection_case cc
    join accounting_invoice ai on ai.id = new.invoice_id
    where cc.resident_id = ai.resident_id
      and cc.payer_alias_id = ai.payer_alias_id
      and cc.status <> 'closed'
  loop
    -- What is still genuinely owed for this resident + payer.
    select coalesce(sum(ai.balance),0) into v_open
    from accounting_invoice ai
    where ai.resident_id = v_case.resident_id
      and ai.payer_alias_id = v_case.payer_alias_id
      and ai.status not in ('paid','void')
      and coalesce(ai.is_soft_deleted,false) = false
      and ai.voided_at is null;

    update collection_case set balance_due = v_open, last_activity_at = now()
     where id = v_case.id;

    if v_open <= 0 then
      update collection_case
         set status='closed', closed_at=now(), balance_due=0,
             notes = coalesce(notes||' | ','')||'Closed automatically on '
                  ||to_char(new.payment_date,'Mon DD YYYY')||' - balance paid in full.'
       where id = v_case.id;

      update collection_payment_plan set status='completed', updated_at=now()
       where collection_case_id = v_case.id and status='active';

      update collections_worklist_item
         set status='done', completed_at=now()
       where collection_case_id = v_case.id and status='open';
    else
      -- Still owing, but a payment plan period may now be met, which stands the
      -- case down for the rest of the month.
      if exists (select 1 from collection_payment_plan
                  where collection_case_id = v_case.id and status='active') then
        if collections_case_stood_down(v_case.id) then
          update collections_worklist_item set status='deferred'
           where collection_case_id = v_case.id and status='open';
        end if;
      end if;
    end if;
  end loop;

  return new;
end $$;

drop trigger if exists trg_payment_clears_collections on accounting_payment;
create trigger trg_payment_clears_collections
  after insert on accounting_payment
  for each row execute function payment_clears_collections_queue();
