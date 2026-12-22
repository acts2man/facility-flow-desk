-- Returned check (NSF), one resident at home #6 (LLC-0007): check #107 for $1,586.65, posted 12/10/2026 as two rows
-- of one check group ($473.72 on the December invoice, $1,112.93 on the January invoice), came back from the bank on
-- 12/22/2026 marked NSF. Leadership approved voiding it, noting the account and putting it in collections.
--
-- This does what record_returned_payment() (20261214233000) does for a returned payment, for both rows of the check:
-- soft void with the structured soft_deleted_* columns and the "[VOIDED ...] returned unpaid MM/DD/YYYY" marker the
-- statements read, invoice balance recomputed from its parts, one returned_payment_event per row (fee none, resend
-- none), one billing_audit_log row. It is a migration because that function needs a signed-in finance login.
-- Not done here on purpose: no returned-check fee, no invoice resend (Leadership did not ask for either). The daily
-- run_late_fees job may still add the profile's late fee to the reopened December invoice, as for any past-due invoice.
--
-- Then it opens the Private Pay collection case exactly as run_collections_automation() would tomorrow morning, and
-- adds one Billing - Collections note (which the existing trigger also posts to the case's history).
--
-- Guarded: does nothing unless both rows, both invoices and the check group are exactly as read on live 2026-12-22,
-- and nothing is already recorded as returned. Re-running it is a no-op. Dry run on live (rolled back) matched.

do $mig$
declare
  c_resident constant uuid := '90077458-1bf6-42ff-a251-52b627b51393';
  c_pay1     constant uuid := '7de9f739-9baf-4e0e-bf48-4f5d55a034c3';  -- 473.72 on the December invoice
  c_pay2     constant uuid := '7f20824d-6f3e-419b-8c7d-bf37152bf2dc';  -- 1112.93 on the January invoice
  c_inv1     constant uuid := '9b37e0e1-eb9f-4c6d-98f6-472f2a2c54db';
  c_inv2     constant uuid := 'a91b90ef-9824-405d-acd7-af934d566c9c';
  c_group    constant uuid := 'caa5f24b-9f93-4695-9dec-137e98a8a0c0';
  c_payer    constant uuid := '8b9b9573-03e5-488f-80c8-a750ce08d6f2';  -- Private Pay (Resident's Portion)
  c_llc      constant text := 'LLC-0007';
  c_return   constant date := '2026-12-22';
  v_today    date := (now() at time zone 'America/Los_Angeles')::date;
  v_reason   text := 'returned unpaid 12/22/2026 (NSF / insufficient funds) - check #107 for $1,586.65 returned by the bank';
  v_actor    text := 'System';
  v_stamp    text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  v_ok       boolean;
  r          record;
  v_inv      public.accounting_invoice%rowtype;
  v_paid     numeric;
  v_bal      numeric;
  v_status   text;
  v_case     uuid;
  v_note     uuid;
begin
  -- Guard: act only if the check is exactly as it was read on live on 2026-12-22 (two live rows, $1,586.65 total,
  -- same group, same invoices, nothing recorded as returned yet). Anything else: do nothing.
  select count(*) = 2
         and sum(amount) = 1586.65
         and bool_and(not coalesce(is_soft_deleted, false))
         and bool_and(check_group_id = c_group and resident_id = c_resident and llc_id = c_llc
                      and reference_number = '107' and coalesce(payment_kind, 'care') = 'care'
                      and cascaded_from_payment_id is null)
         and bool_and((id = c_pay1 and amount = 473.72 and invoice_id = c_inv1)
                   or (id = c_pay2 and amount = 1112.93 and invoice_id = c_inv2))
    into v_ok
    from public.accounting_payment
   where id in (c_pay1, c_pay2);
  if not coalesce(v_ok, false)
     or exists (select 1 from public.returned_payment_event where payment_id in (c_pay1, c_pay2))
     or exists (select 1 from public.accounting_payment where check_group_id = c_group and id not in (c_pay1, c_pay2))
     or not exists (select 1 from public.accounting_invoice where id = c_inv1 and amount_paid = 2243.07 and total = 2243.07
                    and coalesce(credits_applied,0) = 0 and coalesce(write_offs_applied,0) = 0 and status = 'paid')
     or not exists (select 1 from public.accounting_invoice where id = c_inv2 and amount_paid = 1112.93 and total = 2243.07
                    and coalesce(credits_applied,0) = 0 and coalesce(write_offs_applied,0) = 0 and status = 'open') then
    raise notice 'returned check #107: state changed since it was read; nothing done';
    return;
  end if;

  -- 1. Reverse both rows of the check, the same way record_returned_payment() does (soft void, reason, note marker,
  --    invoice balance recomputed from its parts). No returned-check fee, no invoice resend.
  for r in select id, invoice_id, amount from public.accounting_payment where id in (c_pay1, c_pay2) order by created_at loop
    update public.accounting_payment
       set is_soft_deleted = true,
           soft_deleted_at = now(),
           soft_deleted_by = v_actor,
           soft_deleted_reason = v_reason,
           notes = coalesce(nullif(btrim(notes), '') || E'\n', '') || format('[VOIDED %s by %s: %s]', v_stamp, v_actor, v_reason)
     where id = r.id;

    select * into v_inv from public.accounting_invoice where id = r.invoice_id for update;
    v_paid := greatest(0, coalesce(v_inv.amount_paid, 0) - coalesce(r.amount, 0));
    v_bal  := round(coalesce(v_inv.total, 0) - v_paid - coalesce(v_inv.credits_applied, 0)
                    - coalesce(v_inv.write_offs_applied, 0), 2);
    v_status := case when v_bal <= 0 then 'paid'
                     when v_inv.due_date is not null and v_inv.due_date < v_today then 'overdue'
                     else 'open' end;
    update public.accounting_invoice
       set amount_paid = v_paid, balance = v_bal, status = v_status, last_edited_at = now()
     where id = v_inv.id;

    insert into public.returned_payment_event (payment_id, resident_id, invoice_id, return_date, reason_code, note,
                                               reversed_payment_ids, reversed_amount, fee_amount, fee_line_item_id,
                                               resend_queued, created_by)
    values (r.id, c_resident, r.invoice_id, c_return, 'nsf',
            'Check #107 ($1,586.65) returned by the bank; this row was its part on invoice ' || v_inv.number || '.',
            array[r.id], r.amount, null, null, false, null);
  end loop;

  insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, notes, performed_by,
                                        performed_by_id, performed_at)
  values (c_resident::text, 'Payment', c_pay1::text, 'payment_returned',
          'Check #107 for $1,586.65 returned (NSF / insufficient funds) on 12/22/2026; 2 row(s) reversed ($473.72 on '
          || 'the December invoice, $1,112.93 on the January invoice). No returned check fee. Invoice not resent.',
          'Leadership', null, now());

  -- 2. Collections: open the Private Pay case now, shaped exactly as run_collections_automation creates it
  --    (the 6:30 AM PT run updates it in place from tomorrow).
  select id into v_case from public.collection_case
   where resident_id = c_resident and payer_alias_id = c_payer and status <> 'closed'
   order by created_at desc limit 1;
  if v_case is null then
    insert into public.collection_case (resident_id, llc_id, facility_id, payer_alias_id, payer_name, status, priority,
                                        aging_bucket, balance_due, oldest_due_date, opened_at, last_activity_at, notes)
    select c_resident, c_llc, ai.facility_id, c_payer, coalesce(pa.alias, 'Unknown Payer'), 'active',
           case when v_today - (ai.due_date + coalesce(pa.grace_period_days, 5)) <= 30 then 'medium' else 'high' end,
           case when v_today - (ai.due_date + coalesce(pa.grace_period_days, 5)) <= 30 then '0-30' else '31-60' end,
           ai.balance, ai.due_date + coalesce(pa.grace_period_days, 5), now(), now(),
           'Opened ' || to_char(v_today, 'YYYY-MM-DD') || ': check #107 returned by the bank (NSF), December balance reopened.'
      from public.accounting_invoice ai left join public.payer_alias pa on pa.id = ai.payer_alias_id
     where ai.id = c_inv1
    returning id into v_case;
  end if;

  -- 3. Billing - Collections note on the resident (also posts to that case's collections history).
  insert into public.resident_note (resident_id, llc_id, note_type, body, author_user_id, author_role)
  values (c_resident, c_llc, 'billing_collections',
          'Returned check (NSF). On 12/22/2026 the bank returned check #107 for $1,586.65 (check memo "Dec. Rent", bank post date '
          || '12/17/2026) for insufficient funds. Both parts of the payment were voided: $473.72 on the December '
          || 'invoice LLC0007-INV-2026-0120 (now $473.72 past due) and $1,112.93 on the January invoice '
          || 'LLC0007-INV-2026-0143 (now $2,243.07, due 01/04/2027). Added to the collections queue. - Leadership',
          null, 'system')
  returning id into v_note;
end
$mig$;
