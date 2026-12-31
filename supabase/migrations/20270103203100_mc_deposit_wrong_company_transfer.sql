set local lock_timeout = '3s';

-- MasterCare deposits that landed in the wrong company: one button starts the intercompany transfer.
--
-- Deposit Matching > MasterCare already holds a deposit whose resident's matching invoice is in ANOTHER company
-- ("The matching invoice is in another company. The money landed in the wrong account and needs an intercompany
-- transfer."). Until now someone had to type that transfer in by hand on Intercompany Transfers. Now the hold lists the
-- invoices it could pay (same resident, MasterCare, open, balance exactly the deposit, in another company, not already
-- the target of a live transfer, and whose month had started by the deposit date: MasterCare pays after the month,
-- never ahead) and a person presses the one it pays. mc_deposit_start_transfer() then, in one step:
--   * creates a PENDING intercompany_transfer from the company the money landed in (the deposit's own bank account) to
--     the invoice's company (its one active account, else left for the sender to pick), tied to the invoice, the
--     resident and the deposit (new column intercompany_transfer.bank_transaction_id);
--   * gives the person who sends bank transfers (intercompany_send_assignee(): the 'operations' token holder, else the
--     oldest executive director) one 'intercompany_send' task, the same as a check deposited to the wrong account
--     (migration 20261218144100). The existing triggers close it when the transfer goes in transit;
--   * writes one billing_audit_log row.
-- No payment is posted here and no invoice changes: Confirm on Intercompany Transfers posts the payment to the invoice
-- when the money arrives, exactly as for any transfer tied to an invoice.
--
-- The queue (mc_deposit_queue) now shows a deposit with a live transfer as action 'transfer' (so it is not offered
-- again), and drops it once every transfer for it is confirmed. Never automatic. mc_deposit_plan() is not changed.
-- mc_deposit_apply__impl() (behind Post, Tie, the pick buttons and the automatic run) is the live body (md5 of the body
-- read 2026-12-31: cc2b53e4ae754602247acc10baec12b2) plus ONE check: a deposit with a live (not canceled) transfer is
-- refused, so money already sent to another company can never also be posted in this one.
-- The button is offered only for the exact other-company reason text above; if that wording ever changes the button
-- disappears (fails closed), it never appears on another kind of hold.
--
-- Gate: money_rpc_caller_ok('money') (the same seats as the MasterCare tab and as intercompany_transfer's row policies).
-- Writes intercompany_transfer, task, task_event and billing_audit_log only.

alter table public.intercompany_transfer
  add column if not exists bank_transaction_id uuid references public.bank_transaction (id) on delete restrict;

create index if not exists ix_intercompany_transfer_bank_transaction
  on public.intercompany_transfer (bank_transaction_id)
  where bank_transaction_id is not null;

-- The plan's wording for this kind of hold, in one place.
create or replace function public.mc_deposit_other_company_reason()
returns text language sql immutable set search_path = public, pg_temp as $$
  select 'The matching invoice is in another company. The money landed in the wrong account and needs an intercompany transfer.'::text
$$;

revoke all on function public.mc_deposit_other_company_reason() from public, anon, authenticated;

-- The invoices a held wrong-company deposit could pay. Empty unless the plan is that exact hold.
create or replace function public.mc_deposit_transfer_targets(p_bank_transaction_id uuid, p_plan jsonb default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  d public.bank_transaction%rowtype;
  v_plan jsonb := coalesce(p_plan, public.mc_deposit_plan(p_bank_transaction_id));
  v_res uuid;
begin
  if v_plan->>'action' is distinct from 'hold'
     or v_plan->>'reason' is distinct from public.mc_deposit_other_company_reason()
     or nullif(v_plan->>'resident_id', '') is null then
    return '[]'::jsonb;
  end if;
  select * into d from public.bank_transaction where id = p_bank_transaction_id;
  if not found or d.llc_id is null or d.direction <> 'credit' then
    return '[]'::jsonb;
  end if;
  v_res := (v_plan->>'resident_id')::uuid;
  return coalesce((
    select jsonb_agg(jsonb_build_object('invoice_id', i.id, 'invoice_number', i.number, 'llc_id', i.llc_id,
                                        'period_start', i.period_start, 'period_end', i.period_end,
                                        'balance', i.balance)
                     order by i.period_start, i.id)
      from public.accounting_invoice i
      join public.payer_alias pa on pa.id = i.payer_alias_id
     where i.resident_id = v_res and pa.canonical like 'mastercare%'
       and i.status in ('open', 'overdue') and not coalesce(i.is_soft_deleted, false) and i.voided_at is null
       and abs(i.balance - d.amount) < 0.005
       and i.llc_id is not null and i.llc_id is distinct from d.llc_id
       and i.period_start <= d.transaction_date
       and not exists (select 1 from public.intercompany_transfer t
                        where t.invoice_id = i.id and t.status in ('pending', 'in_transit'))
  ), '[]'::jsonb);
end $$;

revoke all on function public.mc_deposit_transfer_targets(uuid, jsonb) from public, anon, authenticated;

-- One queue row: the plan, unless a transfer was already started for this deposit.
create or replace function public.mc_deposit_queue_row(p_bank_transaction_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_plan jsonb := public.mc_deposit_plan(p_bank_transaction_id);
  v_live int; v_open int; t record; v_targets jsonb;
begin
  select count(*), count(*) filter (where status <> 'confirmed') into v_live, v_open
    from public.intercompany_transfer
   where bank_transaction_id = p_bank_transaction_id and status <> 'canceled';
  if v_live > 0 then
    if v_open = 0 then
      return v_plan || jsonb_build_object('action', 'done', 'reason', 'The intercompany transfer for this deposit is confirmed.');
    end if;
    select x.id, x.status, x.to_llc_id, x.amount, i.number as invoice_number, i.period_start
      into t
      from public.intercompany_transfer x
      left join public.accounting_invoice i on i.id = x.invoice_id
     where x.bank_transaction_id = p_bank_transaction_id and x.status not in ('canceled', 'confirmed')
     order by x.created_at, x.id limit 1;
    return v_plan || jsonb_build_object(
      'action', 'transfer', 'transfer_id', t.id, 'transfer_status', t.status, 'to_llc_id', t.to_llc_id,
      'invoice_number', t.invoice_number, 'period_start', t.period_start,
      'reason', case t.status when 'in_transit' then 'Intercompany transfer sent; waiting for it to arrive.'
                              else 'Intercompany transfer started; waiting to be sent.' end);
  end if;
  if v_plan->>'action' = 'hold' then
    v_targets := public.mc_deposit_transfer_targets(p_bank_transaction_id, v_plan);
    if jsonb_array_length(v_targets) > 0 then
      v_plan := v_plan || jsonb_build_object('transfer_invoices', v_targets);
    end if;
  end if;
  return v_plan;
end $$;

revoke all on function public.mc_deposit_queue_row(uuid) from public, anon, authenticated;

-- Same list as before (20261225211700), each row through mc_deposit_queue_row().
create or replace function public.mc_deposit_queue(p_since date default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_since date := coalesce(p_since, (now() at time zone 'America/Los_Angeles')::date - 90);
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(public.mc_deposit_queue_row(bt.id) order by bt.transaction_date desc, bt.id)
      from bank_transaction bt
     where bt.direction = 'credit' and bt.description ~* 'mastercare' and bt.transaction_date >= v_since
       and not coalesce(bt.has_matched_payments, false) and bt.status not in ('coded', 'reconciled')
       and not exists (select 1 from transaction_allocation a where a.bank_transaction_id = bt.id)
  ), '[]'::jsonb);
end $$;

revoke all on function public.mc_deposit_queue(date) from public, anon;
grant execute on function public.mc_deposit_queue(date) to authenticated;

-- The button. Dry run (default) checks everything and returns what would be created; nothing is written.
create or replace function public.mc_deposit_start_transfer(p_bank_transaction_id uuid, p_invoice_id uuid,
                                                            p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  d public.bank_transaction%rowtype;
  inv public.accounting_invoice%rowtype;
  v_plan jsonb; v_targets jsonb;
  v_from public.bank_account%rowtype;
  v_to_acct uuid; v_to_l4 text; v_from_l4 text;
  v_from_nm text; v_to_nm text; v_res_name text; v_bid text; v_month text;
  v_reason uuid; v_ict uuid; v_sender uuid; v_task uuid;
  v_actor uuid; v_actor_email text;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_money text;
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'not authorized to start transfers' using errcode = '42501';
  end if;
  if p_bank_transaction_id is null or p_invoice_id is null then
    return jsonb_build_object('ok', false, 'error', 'Pick the invoice this deposit pays.');
  end if;

  select * into d from public.bank_transaction where id = p_bank_transaction_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'Deposit not found.'); end if;
  perform pg_advisory_xact_lock(hashtext('mc_deposit_apply'));

  if exists (select 1 from public.intercompany_transfer
              where bank_transaction_id = d.id and status <> 'canceled') then
    return jsonb_build_object('ok', false, 'error', 'A transfer was already started for this deposit. Reload the list.');
  end if;

  v_plan := public.mc_deposit_plan(d.id);
  v_targets := public.mc_deposit_transfer_targets(d.id, v_plan);
  if not exists (select 1 from jsonb_array_elements(v_targets) e where e->>'invoice_id' = p_invoice_id::text) then
    return jsonb_build_object('ok', false,
      'error', 'This deposit changed since it was shown, or that invoice is not one it could pay. Reload and look again.',
      'plan', v_plan);
  end if;

  select * into inv from public.accounting_invoice where id = p_invoice_id for update;
  select * into v_from from public.bank_account where id = d.bank_account_id;
  if not found or v_from.llc_id is distinct from d.llc_id then
    return jsonb_build_object('ok', false, 'error', 'The bank account of this deposit does not belong to its company.');
  end if;
  v_from_l4 := right(regexp_replace(coalesce(v_from.last_four, ''), '[^0-9]', '', 'g'), 4);

  select (array_agg(ba.id))[1], (array_agg(right(regexp_replace(coalesce(ba.last_four, ''), '[^0-9]', '', 'g'), 4)))[1]
    into v_to_acct, v_to_l4
    from public.bank_account ba
   where coalesce(ba.active, true) and ba.llc_id = inv.llc_id
  having count(*) = 1;

  v_from_nm := coalesce((select nullif(btrim(name), '') from public.llc where llc_id = d.llc_id), d.llc_id);
  v_to_nm := coalesce((select nullif(btrim(name), '') from public.llc where llc_id = inv.llc_id), inv.llc_id);
  v_res_name := v_plan->>'resident_name';
  v_bid := v_plan->'memo'->>'billcom_id';
  v_month := to_char(inv.period_start, 'FMMonth YYYY');
  v_money := '$' || to_char(d.amount, 'FM999,999,990.00');
  v_sender := public.intercompany_send_assignee();

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true,
      'amount', d.amount, 'from_llc_id', d.llc_id, 'from_last4', v_from_l4, 'to_llc_id', inv.llc_id,
      'to_last4', v_to_l4, 'invoice_id', inv.id, 'invoice_number', inv.number, 'resident_name', v_res_name,
      'sender_assigned', v_sender is not null);
  end if;

  v_actor := public.effective_actor_uuid(auth.uid());
  select up.email into v_actor_email from public.user_profile up where up.id = v_actor;
  select id into v_reason from public.intercompany_reason where lower(label) = lower('Payer sent payment to wrong LLC') limit 1;

  insert into public.intercompany_transfer (from_llc_id, to_llc_id, resident_id, invoice_id, amount, expected_by,
                                            reference, reason, reason_id, status, payment_method,
                                            from_bank_account_id, to_bank_account_id, bank_transaction_id,
                                            created_by_email)
  values (d.llc_id, inv.llc_id, inv.resident_id, inv.id, d.amount, null,
          'MasterCare ' || coalesce(v_bid, 'deposit') || ' for ' || inv.number || ' (landed in ...' || v_from_l4 || ')',
          'Started from Deposit Matching > MasterCare. MasterCare''s ' || to_char(d.transaction_date, 'MM/DD/YYYY')
            || ' payment of ' || v_money || coalesce(' for ' || v_res_name, '') || ' (' || v_month || ', invoice '
            || inv.number || ') landed in ' || v_from_nm || '''s account ending ' || v_from_l4 || ', but the invoice is '
            || v_to_nm || '''s. Confirming this transfer when it arrives posts the payment to that invoice.',
          v_reason, 'pending', 'intercompany', v_from.id, v_to_acct, d.id, v_actor_email)
  returning id into v_ict;

  if v_sender is not null then
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             department, last_activity_at)
    values (
      'Send bank transfer ' || v_money || ': ' || v_from_nm || ' ...' || v_from_l4 || ' to ' || v_to_nm
        || coalesce(' ...' || v_to_l4, ''),
      'A MasterCare payment (' || v_month || ', invoice ' || inv.number || ') landed in the wrong company''s account ('
        || v_from_nm || ' ...' || v_from_l4 || '). The CRM started the intercompany transfer to move it.'
        || E'\nAmount: ' || v_money
        || E'\nFrom: ' || v_from_nm || ' ...' || v_from_l4
        || E'\nTo: ' || v_to_nm || coalesce(' ...' || v_to_l4, ' (pick the account)')
        || E'\nSend it at the bank, then on Intercompany Transfers press Transfer on it and enter the date you sent it '
        || 'and the date it should arrive. Accounting then gets a task to check the bank on that date.'
        || E'\nOpen: /intercompany-transfers',
      'The transfer is marked in transit on Intercompany Transfers. This task closes by itself when it is.',
      v_today, 'normal', 'auto', 'intercompany_send',
      v_sender, coalesce(v_actor, v_sender), v_sender, 'pending', 'intercompany_transfer', v_ict,
      'accounting', now()
    )
    returning id into v_task;

    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_task, 'created', null, 'pending', v_actor,
            'Created when a MasterCare deposit in the wrong company was sent to an intercompany transfer');
  end if;

  insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by,
                                        performed_by_email, performed_by_id, notes)
  values (inv.resident_id::text, 'bank_transaction', d.id::text, 'mc_deposit_transfer_started',
          jsonb_build_object('transfer_id', v_ict, 'invoice_id', inv.id, 'invoice_number', inv.number,
                             'from_llc_id', d.llc_id, 'to_llc_id', inv.llc_id, 'amount', d.amount)::text,
          'CRM user', v_actor_email, v_actor,
          'MasterCare deposit in the wrong company: intercompany transfer started to ' || inv.number || '.');

  return jsonb_build_object('ok', true, 'transfer_id', v_ict, 'task_id', v_task, 'amount', d.amount,
                            'from_llc_id', d.llc_id, 'to_llc_id', inv.llc_id, 'invoice_number', inv.number);
end $$;

revoke all on function public.mc_deposit_start_transfer(uuid, uuid, boolean) from public, anon;
grant execute on function public.mc_deposit_start_transfer(uuid, uuid, boolean) to authenticated;

-- Post / Tie / pick / automatic run: refuse a deposit whose money went out by an intercompany transfer.
create or replace function public.mc_deposit_apply__impl(p_bank_transaction_id uuid, p_plan_key text,
                                                         p_dry_run boolean, p_auto boolean, p_pick_invoice_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_plan jsonb; d bank_transaction%rowtype; inv accounting_invoice%rowtype;
  v_pid uuid; v_amt numeric; v_bal numeric; v_res jsonb; c record; v_open numeric;
  v_actor uuid; v_actor_email text; v_who text;
begin
  select * into d from bank_transaction where id = p_bank_transaction_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'Deposit not found.'); end if;
  perform pg_advisory_xact_lock(hashtext('mc_deposit_apply'));
  -- Its money was sent to another company by an intercompany transfer (migration 20270103203100): never post it here.
  if exists (select 1 from public.intercompany_transfer
              where bank_transaction_id = d.id and status <> 'canceled') then
    return jsonb_build_object('ok', false, 'error', 'An intercompany transfer was started for this deposit.');
  end if;

  v_plan := public.mc_deposit_plan(p_bank_transaction_id);
  -- A person picked one of the invoices a held deposit could be (several open invoices with exactly this balance
  -- and no month in the memo). Only that kind of hold lists candidate_invoices; a wrong-account hold never does,
  -- so it can never be posted from here. Never automatic.
  if p_pick_invoice_id is not null then
    if p_auto then
      return jsonb_build_object('ok', false, 'error', 'A pick is never automatic.', 'plan', v_plan);
    end if;
    if v_plan->>'action' <> 'hold' or jsonb_typeof(v_plan->'candidate_invoices') is distinct from 'array'
       or not exists (select 1 from jsonb_array_elements(v_plan->'candidate_invoices') e
                       where e->>'invoice_id' = p_pick_invoice_id::text) then
      return jsonb_build_object('ok', false,
        'error', 'This deposit changed since it was shown, or that invoice is not one it could be. Reload and look again.',
        'plan', v_plan);
    end if;
    v_plan := v_plan || jsonb_build_object('action', 'post_new', 'confidence', 'staff_pick',
      'invoice_id', p_pick_invoice_id,
      'invoice_number', (select e->>'invoice_number' from jsonb_array_elements(v_plan->'candidate_invoices') e
                          where e->>'invoice_id' = p_pick_invoice_id::text limit 1),
      'reason', 'Picked by staff from ' || jsonb_array_length(v_plan->'candidate_invoices') || ' possible invoices.',
      'plan_key', p_plan_key);
  end if;
  if v_plan->>'action' not in ('link_existing', 'post_new') then
    return jsonb_build_object('ok', false, 'error', coalesce(v_plan->>'reason', 'Nothing to do.'), 'plan', v_plan);
  end if;
  if p_plan_key is distinct from v_plan->>'plan_key' then
    return jsonb_build_object('ok', false, 'error', 'This deposit changed since it was shown. Reload and look again.',
                              'plan', v_plan);
  end if;
  if p_auto and v_plan->>'confidence' <> 'high' then
    return jsonb_build_object('ok', false, 'error', 'Not high confidence; left for a person.', 'plan', v_plan);
  end if;

  if p_auto then
    v_actor := null; v_actor_email := 'system'; v_who := 'System (automatic)';
  else
    v_actor := public.effective_actor_uuid(auth.uid());
    select up.email into v_actor_email from user_profile up where up.id = v_actor;
    v_who := 'CRM user';
  end if;

  if v_plan->>'action' = 'link_existing' then
    v_res := public.reconcile_deposit_to_payments__impl(
      p_bank_transaction_id,
      array(select jsonb_array_elements_text(v_plan->'payment_ids')::uuid), null);
    if not coalesce((v_res->>'ok')::boolean, false) then
      raise exception 'link failed: %', v_res->>'error';
    end if;
    insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by,
                                   performed_by_email, performed_by_id, notes)
    values (v_plan->>'resident_id', 'bank_transaction', d.id::text, 'mc_deposit_linked', v_plan::text, v_who,
            v_actor_email, v_actor, 'MasterCare deposit tied to the payment already posted.');
  else
    select * into inv from accounting_invoice where id = (v_plan->>'invoice_id')::uuid for update;
    if inv.status not in ('open', 'overdue') or abs(inv.balance - d.amount) >= 0.005
       or inv.llc_id is distinct from d.llc_id then
      raise exception 'invoice % no longer matches', inv.number;
    end if;

    insert into accounting_payment
      (llc_id, facility_id, invoice_id, resident_id, customer_id, payer_alias_id, amount, payment_date, method,
       reference_number, status, notes, posted_by_email, created_by_id, payment_kind, bank_transaction_id)
    values (inv.llc_id, inv.facility_id, inv.id, inv.resident_id, inv.customer_id, inv.payer_alias_id, d.amount,
            d.transaction_date, 'ach',
            coalesce(v_plan->'memo'->>'billcom_id', 'BANK-' || left(d.id::text, 8)), 'completed',
            'MasterCare deposit ' || to_char(d.transaction_date, 'MM/DD/YY') || ' (bank feed), memo "Inv '
              || coalesce(v_plan->'memo'->>'initial', '') || ' ' || coalesce(v_plan->'memo'->>'surname', '')
              || '". Posted by ' || case when p_auto then 'System' else 'staff' end || ' from the bank deposit.',
            v_actor_email, v_actor::text, 'care', d.id)
    returning id into v_pid;

    select amount into v_amt from accounting_payment where id = v_pid;   -- re-read: the cascade must move nothing
    if abs(v_amt - d.amount) >= 0.005 then
      raise exception 'the overpayment cascade moved money off invoice %', inv.number;
    end if;

    v_bal := round(inv.total - (coalesce(inv.amount_paid, 0) + v_amt) - coalesce(inv.credits_applied, 0)
                   - coalesce(inv.write_offs_applied, 0), 2);
    update accounting_invoice
       set amount_paid = round(coalesce(amount_paid, 0) + v_amt, 2),
           balance = v_bal,
           status = case when v_bal <= 0 then 'paid' when status = 'overdue' then 'overdue' else 'open' end
     where id = inv.id;

    for c in
      select cc.id from collection_case cc
       where cc.resident_id = inv.resident_id and cc.payer_alias_id = inv.payer_alias_id and cc.status <> 'closed'
    loop
      select coalesce(sum(ai.balance), 0) into v_open from accounting_invoice ai
       where ai.resident_id = inv.resident_id and ai.payer_alias_id = inv.payer_alias_id
         and ai.status not in ('paid', 'void') and coalesce(ai.is_soft_deleted, false) = false and ai.voided_at is null;
      update collection_case set balance_due = greatest(v_open, 0), last_activity_at = now() where id = c.id;
      if v_open <= 0 then
        update collection_case set status = 'closed', closed_at = now(), balance_due = 0,
          notes = coalesce(notes || ' | ', '') || 'Closed automatically on '
                  || to_char(d.transaction_date, 'Mon DD YYYY') || ' - balance paid in full.'
         where id = c.id;
        update collection_payment_plan set status = 'completed', updated_at = now()
         where collection_case_id = c.id and status = 'active';
        update collections_worklist_item set status = 'done', completed_at = now()
         where collection_case_id = c.id and status = 'open';
      end if;
    end loop;

    update bank_transaction set status = 'reconciled', updated_at = now() where id = d.id;

    insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by,
                                   performed_by_email, performed_by_id, notes)
    values (inv.resident_id::text, 'accounting_payment', v_pid::text,
            case when p_auto then 'mc_deposit_autopost' when p_pick_invoice_id is not null then 'mc_deposit_posted_pick' else 'mc_deposit_posted' end, v_plan::text, v_who,
            v_actor_email, v_actor,
            'MasterCare deposit posted to invoice ' || inv.number || ' from the bank deposit.'
              || case when p_pick_invoice_id is not null then ' Invoice picked by staff; the memo did not say which month.' else '' end);
  end if;

  if p_dry_run then
    raise exception using errcode = 'P0001', message = 'mc_deposit_dry_run',
      detail = jsonb_build_object('plan', v_plan, 'payment_id', v_pid)::text;
  end if;
  return jsonb_build_object('ok', true, 'action', v_plan->>'action', 'payment_id', v_pid, 'plan', v_plan);
end $$;

revoke all on function public.mc_deposit_apply__impl(uuid, text, boolean, boolean, uuid) from public, anon, authenticated;

