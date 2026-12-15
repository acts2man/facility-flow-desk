-- TKT-01068: one "Payment returned" action for a bounced check.
--
-- Today a bounced check takes four manual steps: void the payment (which refuses a bank-matched payment), type words
-- the statement happens to recognise into an optional reason, hand-add a fee line, resend. This adds one server-side
-- action that does it atomically:
--   * reverses the payment AND, for a cascaded payment, its parent and every cascaded child, on every invoice they
--     credited (soft void with the structured soft_deleted_at / _by / _reason columns plus the "[VOIDED ...]" note
--     marker the statements already read, always worded "returned unpaid <MM/DD/YYYY>" so the customer sees the
--     reversal whatever the bank called it: NSF, insufficient funds, stopped payment, chargeback);
--   * recomputes each invoice's balance from its parts (total - amount_paid - credits - write-offs), never by delta;
--   * optionally adds ONE returned-check fee line (default $35, from returned_check_fee_default()) to the payment's own
--     invoice, idempotent per payment (unique key on returned_payment_event.payment_id), and queues the updated invoice
--     for resend the same way run_late_fees does;
--   * never charges the $100 late fee. run_late_fees (cron run-late-fees-daily) already charges it once the reopened
--     invoice is past its grace period; this action only reports whether it is already on the invoice.
-- The bank deposit is left reconciled: the deposit really cleared, and the bank's separate returned-item debit is
-- coded as before. That is why this action, unlike the plain void, does not refuse a bank-matched payment.
--
-- Not changed: run_late_fees, the invoice generators, cascade_payment_to_oldest, the plain Void button, statements code.

create table if not exists public.returned_payment_event (
  id                 uuid primary key default gen_random_uuid(),
  payment_id         uuid not null unique references public.accounting_payment(id),
  resident_id        uuid,
  invoice_id         uuid references public.accounting_invoice(id),
  return_date        date not null,
  reason_code        text not null check (reason_code in ('nsf', 'stopped_payment', 'account_closed', 'chargeback', 'other')),
  note               text check (note is null or char_length(note) <= 500),
  reversed_payment_ids uuid[] not null,
  reversed_amount    numeric(12,2) not null,
  fee_amount         numeric(12,2),
  fee_line_item_id   uuid,
  resend_queued      boolean not null default false,
  created_by         uuid,
  created_at         timestamptz not null default now()
);

alter table public.returned_payment_event enable row level security;
revoke all on public.returned_payment_event from public, anon, authenticated;
grant select on public.returned_payment_event to authenticated;
grant all on public.returned_payment_event to service_role;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'returned_payment_event'
                    and policyname = 'returned_payment_event_select_money_seat') then
    create policy returned_payment_event_select_money_seat on public.returned_payment_event
      for select to authenticated using ((select public.can_use_billing_money_tables()));
  end if;
end $$;

-- The returned-check fee. Changed only by a migration (not app_config, which any signed-in login can write).
create or replace function public.returned_check_fee_default()
returns numeric
language sql
immutable
as $$ select 35.00::numeric $$;

create or replace function public.record_returned_payment(
  p_payment_id   uuid,
  p_return_date  date,
  p_reason_code  text,
  p_note         text default null,
  p_charge_fee   boolean default true,
  p_queue_resend boolean default true,
  p_dry_run      boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today    date := (now() at time zone 'America/Los_Angeles')::date;
  v_pay      public.accounting_payment%rowtype;
  v_root     uuid;
  v_ids      uuid[];
  v_total    numeric := 0;
  v_actor    text;
  v_reason   text;
  v_label    text;
  v_note     text := nullif(btrim(translate(coalesce(p_note, ''), '[]', '()')), '');
  v_fee      numeric := public.returned_check_fee_default();
  v_inv      public.accounting_invoice%rowtype;
  v_root_inv uuid;
  v_line     uuid;
  v_invs     jsonb := '[]'::jsonb;
  v_warn     text[] := '{}';
  v_late_on  boolean;
  r          record;
  v_paid     numeric;
  v_bal      numeric;
  v_status   text;
begin
  if not public.can_use_billing_money_tables() then
    raise exception 'Only billing and finance seats can record a returned payment.' using errcode = '42501';
  end if;
  if p_return_date is null or p_return_date > v_today then
    raise exception 'Enter the date the bank returned the payment (today or earlier).' using errcode = '22023';
  end if;
  if coalesce(p_reason_code, '') not in ('nsf', 'stopped_payment', 'account_closed', 'chargeback', 'other') then
    raise exception 'Choose why the payment was returned.' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'The note can be at most 500 characters.' using errcode = '22023';
  end if;

  select * into v_pay from public.accounting_payment where id = p_payment_id for update;
  if not found then
    raise exception 'Payment not found.' using errcode = '22023';
  end if;
  if exists (select 1 from public.returned_payment_event e
              where e.payment_id = coalesce(v_pay.cascaded_from_payment_id, v_pay.id)) then
    raise exception 'This payment is already recorded as returned.' using errcode = '23505';
  end if;
  if coalesce(v_pay.is_soft_deleted, false) then
    raise exception 'This payment is already voided.' using errcode = '22023';
  end if;
  if coalesce(v_pay.payment_kind, 'care') <> 'care' then
    raise exception 'This is a card or processing fee row, not a payment. Void it with the regular Void button.' using errcode = '22023';
  end if;

  -- The whole check: the payment it arrived as, plus every row it was cascaded into.
  v_root := coalesce(v_pay.cascaded_from_payment_id, v_pay.id);
  if exists (select 1 from public.returned_payment_event e where e.payment_id = v_root) then
    raise exception 'This payment is already recorded as returned.' using errcode = '23505';
  end if;

  select array_agg(p.id order by p.cascaded_from_payment_id nulls first, p.created_at) into v_ids
    from public.accounting_payment p
   where (p.id = v_root or p.cascaded_from_payment_id = v_root)
     and coalesce(p.is_soft_deleted, false) = false;

  perform 1 from public.accounting_payment where id = any(v_ids) for update;

  select amount into v_total from public.accounting_payment where id = v_root;
  v_total := coalesce(v_total, 0);

  v_label := case p_reason_code
               when 'nsf' then 'NSF / insufficient funds'
               when 'stopped_payment' then 'payer stopped payment'
               when 'account_closed' then 'account closed'
               when 'chargeback' then 'chargeback'
               else 'returned by the bank' end;
  -- Always contains "returned unpaid" and an MM/DD/YYYY date: statementDisplay.js shows it as a visible reversal
  -- dated the return date.
  v_reason := format('returned unpaid %s (%s)%s', to_char(p_return_date, 'MM/DD/YYYY'), v_label,
                     case when v_note is not null then ' - ' || v_note else '' end);
  v_actor := coalesce((select email from public.user_profile where id = auth.uid()), 'system');

  -- Invoice the fee would land on: the check's own invoice.
  select invoice_id into v_root_inv from public.accounting_payment where id = v_root;
  select * into v_inv from public.accounting_invoice where id = v_root_inv;
  if p_charge_fee and (v_inv.id is null or coalesce(v_inv.status, '') in ('void', 'write_off', 'credit_memo')
                       or coalesce(v_inv.is_soft_deleted, false) or v_inv.voided_at is not null) then
    raise exception 'This payment is not on an open invoice, so the returned-check fee cannot be added. Untick the fee and try again.'
      using errcode = '22023';
  end if;
  v_late_on := coalesce(v_inv.late_fee_applied, false);

  if exists (select 1 from public.collection_payment_plan pl join public.collection_case cc on cc.id = pl.collection_case_id
              where pl.status = 'active' and cc.resident_id = v_pay.resident_id) then
    v_warn := v_warn || 'This resident has an active payment arrangement.';
  end if;
  if exists (select 1 from public.resident_billing_flag rbf join public.billing_flag bf on bf.id = rbf.billing_flag_id
              where rbf.resident_id = v_pay.resident_id and bf.name = 'No Late Fee' and rbf.dismissed_at is null) then
    v_warn := v_warn || 'This resident is flagged "No Late Fee".';
  end if;

  -- Reverse every row of the check, invoice by invoice.
  for r in
    select p.id, p.invoice_id, p.amount from public.accounting_payment p where p.id = any(v_ids)
  loop
    if not p_dry_run then
      update public.accounting_payment
         set is_soft_deleted = true,
             soft_deleted_at = now(),
             soft_deleted_by = v_actor,
             soft_deleted_reason = v_reason,
             notes = btrim(coalesce(notes, '') || E'\n' ||
                     format('[VOIDED %s by %s: %s]', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), v_actor, v_reason))
       where id = r.id;
    end if;

    if r.invoice_id is not null then
      select * into v_inv from public.accounting_invoice where id = r.invoice_id for update;
      if found and coalesce(v_inv.status, '') not in ('void', 'write_off', 'credit_memo') then
        v_paid := greatest(0, coalesce(v_inv.amount_paid, 0) - coalesce(r.amount, 0));
        v_bal  := round(coalesce(v_inv.total, 0) - v_paid - coalesce(v_inv.credits_applied, 0)
                        - coalesce(v_inv.write_offs_applied, 0), 2);
        v_status := case when v_bal <= 0 then 'paid'
                         when v_inv.due_date is not null and v_inv.due_date < v_today then 'overdue'
                         else 'open' end;
        if not p_dry_run then
          update public.accounting_invoice
             set amount_paid = v_paid, balance = v_bal, status = v_status, last_edited_at = now()
           where id = v_inv.id;
        end if;
        v_invs := v_invs || jsonb_build_object('invoice_id', v_inv.id, 'number', v_inv.number,
                                               'balance_before', v_inv.balance, 'balance_after', v_bal,
                                               'status_after', v_status);
      end if;
    end if;
  end loop;

  -- Back to the check's own invoice (the loop above reused v_inv).
  v_inv := null;
  select * into v_inv from public.accounting_invoice where id = v_root_inv;

  -- The fee, once, on the check's own invoice.
  if p_charge_fee then
    if not p_dry_run then
      insert into public.invoice_line_item
        (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
      values (v_inv.id, v_inv.resident_id, 'Returned Check Fee', 'other', 1, v_fee, v_fee, v_inv.period_start, v_inv.period_end)
      returning id into v_line;

      update public.accounting_invoice
         set subtotal = coalesce(subtotal, 0) + v_fee,
             total    = coalesce(total, 0) + v_fee,
             balance  = round(coalesce(total, 0) + v_fee - coalesce(amount_paid, 0) - coalesce(credits_applied, 0)
                              - coalesce(write_offs_applied, 0), 2),
             status   = case when coalesce(status, '') = 'paid' then
                               case when due_date is not null and due_date < v_today then 'overdue' else 'open' end
                             else status end,
             last_edited_at = now()
       where id = v_inv.id;
    end if;
  end if;

  if p_queue_resend and v_inv.id is not null and not p_dry_run then
    update public.accounting_invoice
       set delivery_status = 'queued', scheduled_send_at = now() + interval '15 minutes'
     where id = v_inv.id;
  end if;

  if not p_dry_run then
    insert into public.returned_payment_event (payment_id, resident_id, invoice_id, return_date, reason_code, note,
                                               reversed_payment_ids, reversed_amount, fee_amount, fee_line_item_id,
                                               resend_queued, created_by)
    values (v_root, v_pay.resident_id, v_inv.id, p_return_date, p_reason_code, v_note, v_ids, v_total,
            case when p_charge_fee then v_fee end, v_line, p_queue_resend and v_inv.id is not null,
            public.effective_actor_uuid(auth.uid()));

    insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, notes, performed_by,
                                          performed_by_id, performed_at)
    values (v_pay.resident_id::text, 'Payment', v_root::text, 'payment_returned',
            format('Payment of $%s returned (%s) on %s; %s row(s) reversed.%s%s',
                   to_char(v_total, 'FM999999990.00'), v_label, to_char(p_return_date, 'MM/DD/YYYY'),
                   coalesce(array_length(v_ids, 1), 0),
                   case when p_charge_fee then format(' Returned check fee $%s added to invoice %s.',
                                                      to_char(v_fee, 'FM999999990.00'), coalesce(v_inv.number, '—'))
                        else ' No returned check fee.' end,
                   case when p_queue_resend and v_inv.id is not null then ' Invoice queued to resend.' else '' end),
            v_actor, public.effective_actor_uuid(auth.uid()), now());
  end if;

  return jsonb_build_object(
    'dry_run', p_dry_run,
    'payment_id', v_root,
    'amount', v_total,
    'rows_reversed', coalesce(array_length(v_ids, 1), 0),
    'invoices', v_invs,
    'fee', case when p_charge_fee then v_fee end,
    'fee_invoice', v_inv.number,
    'late_fee_already_applied', v_late_on,
    'resend_queued', p_queue_resend and v_inv.id is not null,
    'warnings', to_jsonb(v_warn)
  );
end;
$$;

revoke all on function public.record_returned_payment(uuid, date, text, text, boolean, boolean, boolean) from public, anon;
grant execute on function public.record_returned_payment(uuid, date, text, text, boolean, boolean, boolean)
  to authenticated, service_role;
