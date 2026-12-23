-- Remove two duplicate legacy QuickBooks invoices that were entered a second time on 2026-12-18.
-- Requested by leadership 2026-12-21 (invoice delete failed on accounting_payment_invoice_id_fkey).
--
-- Each QuickBooks invoice was already in the CRM from the September legacy import (number with the
-- resident's initials). The 2026-12-18 entry created a second invoice with the bare QB number AND a
-- second payment for the same bank deposit, so the period and the deposit are each counted twice.
-- Read on live 2026-12-21:
--
--   W.J. (LLC-0001, home #15), period 2025-08-22..2025-08-31, MasterCare Recuperative
--     KEEP   155232-WJ  2148179b-15cb-4be7-a948-781c29f80b45  $2,027.00 paid, payment ecb683da-... 2025-12-17
--     REMOVE 155232     285c6187-593a-4e82-9b41-e8fedca30e71  $2,027.00 paid, payment 5021de7f-... 2025-12-17
--   J.F. (LLC-0001), period 2025-04-15..2025-04-30
--     KEEP   155018-JF  e8f999be-d330-4f15-a038-0594ea3f1293  $3,031.05 paid, payment 21dd9e59-... 2025-05-06
--     REMOVE 155018     94af11b0-ace2-4c78-bcd4-d40d94181441  $3,031.05 paid, payment 781543c9-... 2025-05-06
--
-- Removing the duplicate payment together with its duplicate invoice leaves the kept invoice exactly
-- as it is (total, amount_paid, balance, status unchanged). Moving the payment onto the kept invoice
-- instead would pay it twice. The only other rows tied to the duplicates are one invoice_line_item each
-- (ON DELETE CASCADE) and audit rows, which are kept. When the kept invoice has no attachment, the duplicate's
-- attachment link (the QB PDF) is copied onto it first, so no document link is lost.
--
-- Guarded, per pair: nothing happens for a pair unless every check passes (exact ids, numbers, amounts,
-- dates, the kept invoice and its own payment still present and matching, nothing else attached to the
-- duplicate payment or invoice). A pair that fails a check is left untouched and a NOTICE says why.

do $$
declare
  pair record;
  why text;
begin
  for pair in
    select * from (values
      ('285c6187-593a-4e82-9b41-e8fedca30e71'::uuid, '155232',    '5021de7f-d062-4422-9854-8187777cd553'::uuid,
       '2148179b-15cb-4be7-a948-781c29f80b45'::uuid, '155232-WJ', 'ecb683da-44d1-463a-a303-1b750158aa88'::uuid,
       'ee841d85-000a-470b-a90b-761648fb7c85'::uuid, 2027.00::numeric, date '2025-12-17',
       date '2025-08-22', date '2025-08-31'),
      ('94af11b0-ace2-4c78-bcd4-d40d94181441'::uuid, '155018',    '781543c9-d8a4-4491-8fc9-b1f1d8ecaffb'::uuid,
       'e8f999be-d330-4f15-a038-0594ea3f1293'::uuid, '155018-JF', '21dd9e59-6095-4a94-9636-73268acc8b6e'::uuid,
       '7fec5f37-4f04-4667-bc9a-c270a7609c0d'::uuid, 3031.05::numeric, date '2025-05-06',
       date '2025-04-15', date '2025-04-30')
    ) v(dup_inv, dup_no, dup_pay, keep_inv, keep_no, keep_pay, resident, amt, pay_date, p_start, p_end)
  loop
    why := null;

    if not exists (select 1 from public.accounting_invoice i
                   where i.id = pair.dup_inv and i.number = pair.dup_no and i.resident_id = pair.resident
                     and i.total = pair.amt and i.period_start = pair.p_start and i.period_end = pair.p_end
                     and i.is_legacy_import and i.legacy_qb_invoice_number = split_part(pair.dup_no, '-', 1)) then
      why := 'duplicate invoice missing or changed';
    elsif not exists (select 1 from public.accounting_invoice i
                      where i.id = pair.keep_inv and i.number = pair.keep_no and i.resident_id = pair.resident
                        and i.total = pair.amt and i.amount_paid = pair.amt and i.balance = 0 and i.status = 'paid'
                        and i.period_start = pair.p_start and i.period_end = pair.p_end
                        and not i.is_soft_deleted) then
      why := 'kept invoice missing or changed';
    elsif not exists (select 1 from public.accounting_payment p
                      where p.id = pair.keep_pay and p.invoice_id = pair.keep_inv and p.amount = pair.amt
                        and p.payment_date = pair.pay_date and not p.is_soft_deleted) then
      why := 'kept payment missing or changed';
    elsif (select count(*) from public.accounting_payment p where p.invoice_id = pair.dup_inv) <> 1
       or not exists (select 1 from public.accounting_payment p
                      where p.id = pair.dup_pay and p.invoice_id = pair.dup_inv and p.amount = pair.amt
                        and p.payment_date = pair.pay_date and p.resident_id = pair.resident
                        and p.bank_transaction_id is null and p.applied_to_invoice_id is null
                        and p.cascaded_from_payment_id is null and not p.cascade_reduced) then
      why := 'duplicate payment missing, changed, or not the only payment on the duplicate invoice';
    elsif exists (select 1 from public.accounting_payment where cascaded_from_payment_id = pair.dup_pay)
       or exists (select 1 from public.payment_allocation where payment_id = pair.dup_pay)
       or exists (select 1 from public.bank_payment_match where payment_id = pair.dup_pay)
       or exists (select 1 from public.resident_cash_refund_part where payment_id = pair.dup_pay or leftover_payment_id = pair.dup_pay)
       or exists (select 1 from public.returned_payment_event where payment_id = pair.dup_pay or invoice_id = pair.dup_inv) then
      why := 'something is attached to the duplicate payment';
    elsif exists (select 1 from public.accounting_invoice where applied_to_invoice_id = pair.dup_inv)
       or exists (select 1 from public.collection_effort where invoice_id = pair.dup_inv)
       or exists (select 1 from public.invoice_delivery_log where invoice_id = pair.dup_inv)
       or exists (select 1 from public.mastercare_remittance where matched_invoice_id = pair.dup_inv)
       or exists (select 1 from public.invoice_pay_link where invoice_id = pair.dup_inv)
       or exists (select 1 from public.invoice_pending_payment where invoice_id = pair.dup_inv)
       or exists (select 1 from public.collections_worklist_item where invoice_id = pair.dup_inv)
       or exists (select 1 from public.collections_reminder_log where invoice_id = pair.dup_inv)
       or (select count(*) from public.invoice_line_item where invoice_id = pair.dup_inv) <> 1 then
      why := 'something is attached to the duplicate invoice';
    end if;

    if why is not null then
      raise notice 'Skipped duplicate % (kept %): %', pair.dup_no, pair.keep_no, why;
      continue;
    end if;

    -- Keep the duplicate's PDF reachable: when the kept invoice has no attachment, copy the duplicate's
    -- links onto it (155018-JF has none; 155232-WJ already has its own PDF, uploaded 2026-12-21, so it is
    -- left as it is). Only attachment_urls changes.
    update public.accounting_invoice k
    set attachment_urls = d.attachment_urls
    from public.accounting_invoice d
    where k.id = pair.keep_inv and d.id = pair.dup_inv
      and coalesce(cardinality(k.attachment_urls), 0) = 0
      and coalesce(cardinality(d.attachment_urls), 0) > 0;

    delete from public.accounting_payment where id = pair.dup_pay and invoice_id = pair.dup_inv;
    delete from public.accounting_invoice where id = pair.dup_inv and number = pair.dup_no;
    raise notice 'Removed duplicate % and its payment (kept %)', pair.dup_no, pair.keep_no;
  end loop;
end $$;
