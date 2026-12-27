-- Data correction, per leadership decision 2026-12-26/27 (approved 2026-12-27).
-- CB (LLC-0001): $2,660 cash on account was refunded by cleared check 1899 (9/28); record it as a refund
--   (same records refund_cash_on_account() writes; the payment is reversed, never deleted).
-- CM (LLC-0012): soft-delete a duplicate $3,233.12 row (QuickBooks bank-feed copy of the real payment).
-- EM (LLC-0004): soft-delete a duplicate hand-keyed $2,432.40 row (QuickBooks has one payment, already applied).
-- Every item is exact-id guarded; a changed row makes that item skip with a WARNING. Re-run safe.
-- Rolled-back dry run on a local copy (0 warnings) and an independent second review passed before merge.
do $mig$
declare r jsonb;
begin
begin  -- CB LLC-0001 (cash on account $2,660 refunded by cleared check 1899: record the refund the resident_cash_refund way)
  declare
    v_res  constant uuid := 'd623c202-d8a5-4c62-b91c-fa55b1135e88';
    v_pay  constant uuid := 'caadb834-2a0d-4a7b-bc55-61fc83fcc779';   -- 2,660 held as cash on account (ref 0096667640)
    v_chk  constant uuid := '84e31e89-5b0f-47f4-a05f-eabb908cc939';   -- check_register: check 1899, 2,660, cleared
    v_bank constant uuid := '157e969e-2f9e-460d-91a6-3ecb61c1a443';   -- bank debit 2026-09-28, CHECK 1899, 2,660
    v_ta   constant uuid := '9b9e200d-5ccb-4478-9aac-c31cc6d0c7fd';   -- the bank row's one allocation (999)
    v_fac  constant uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
    v_c999 constant uuid := '3c326431-c3c3-438c-9ab0-56217aa8921a';
    v_c970 constant uuid := 'ecc81aaf-355a-4526-8d62-6d2a39b2a259';
    v_note constant text := 'per leadership decision 2026-12-26: refund check 1899 ($2,660, cleared 2026-09-28) paid out the resident''s cash on account; recorded after the fact the way refund_cash_on_account() records a refund';
    v_ref uuid;
    v_pool numeric;
  begin
    if not (
      (select count(*) from public.accounting_payment where id = v_pay and resident_id = v_res and llc_id = 'LLC-0001'
         and amount = 2660 and invoice_id is null and applied_to_invoice_id is null and bank_transaction_id is null
         and status = 'completed' and coalesce(is_soft_deleted,false) = false and coalesce(payment_kind,'care') = 'care'
         and reference_number = '0096667640' and payment_date = '2026-09-01') = 1
      -- this is all of her cash on account at LLC-0001 (the pool refund_cash_on_account() draws from)
      and (select coalesce(sum(abs(amount)),0) from public.accounting_payment
            where resident_id = v_res and invoice_id is null and applied_to_invoice_id is null
              and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed'
              and coalesce(payment_kind,'care') = 'care' and (llc_id is null or llc_id = 'LLC-0001')) = 2660
      and (select count(*) from public.check_register where id = v_chk and llc_id = 'LLC-0001' and check_number = '1899'
         and amount = 2660 and status = 'cleared' and check_type = 'payment' and category_id = v_c999
         and matched_bank_transaction_id = v_bank and voided_at is null
         and jsonb_array_length(coalesce(allocations,'[]'::jsonb)) = 1
         and (allocations->0->>'amount')::numeric = 2660 and allocations->0->>'expense_category_id' = v_c999::text) = 1
      and (select count(*) from public.bank_transaction where id = v_bank and llc_id = 'LLC-0001' and amount = 2660
         and direction = 'debit' and check_number = '1899' and transaction_date = '2026-09-28' and status = 'coded'
         and coalesce(has_matched_payments,false) = false) = 1
      and (select count(*) from public.transaction_allocation where bank_transaction_id = v_bank) = 1
      and (select count(*) from public.transaction_allocation where id = v_ta and bank_transaction_id = v_bank
         and amount = 2660 and expense_category_id = v_c999) = 1
      and (select count(*) from public.resident_cash_refund where check_register_id = v_chk) = 0
      and (select count(*) from public.resident_cash_refund_part where payment_id = v_pay) = 0
      and (select count(*) from public.expense_category where id = v_c970 and btrim(code::text) = '970') = 1
    ) then
      raise warning 'CB: payment, check 1899, bank row or allocation no longer as read on 2026-12-27, skipped';
    else
      insert into public.resident_cash_refund (resident_id, check_register_id, llc_id, amount, note, created_by)
      values (v_res, v_chk, 'LLC-0001', 2660,
              'Check #1899 (cleared 2026-09-28) recorded as the refund of cash on account, per leadership decision 2026-12-26', null)
      returning id into v_ref;

      update public.accounting_payment
         set status = 'reversed',
             notes  = case when coalesce(notes,'') <> '' then notes || ' ' else '' end
                      || 'Refunded $2660.00 to the resident by check #1899 on 2026-09-23.',
             updated_at = now()
       where id = v_pay and status = 'completed' and amount = 2660;
      if not found then raise exception 'CB: payment % not marked refunded', v_pay; end if;

      insert into public.resident_cash_refund_part (refund_id, payment_id, leftover_payment_id, amount, prior_status)
      values (v_ref, v_pay, null, 2660, 'completed');

      update public.check_register
         set check_type = 'refund', category_id = v_c970,
             allocations = jsonb_build_array(jsonb_build_object(
               'facility_id', v_fac, 'expense_category_id', v_c970, 'resident_id', v_res,
               'staff_id', null, 'amount', 2660, 'notes', 'Cash on account refund')),
             updated_at = now()
       where id = v_chk and check_type = 'payment' and category_id = v_c999;
      if not found then raise exception 'CB: check 1899 not recoded'; end if;

      update public.transaction_allocation set expense_category_id = v_c970
       where id = v_ta and expense_category_id = v_c999;
      if not found then raise exception 'CB: bank allocation not recoded'; end if;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values
       (v_res::text, 'Payment', v_ref::text, 'cash_refunded',
        'Refunded $2660.00 of cash on account by check #1899 (1 payment used). Cash on account now $0.00.', 'System', now(), v_note),
       (v_res::text, 'Payment', v_pay::text, 'payment_edited',
        'status: completed -> reversed (refunded by check 1899; amount 2660 unchanged; invoice_id null unchanged)', 'System', now(), v_note),
       (v_res::text, 'CheckRegister', v_chk::text, 'check_recoded',
        'check_type: payment -> refund; category: 999 -> 970; allocations[0].expense_category_id: 999 -> 970; allocations[0].resident_id: null -> resident; allocations[0].notes: '''' -> Cash on account refund', 'System', now(), v_note),
       (v_res::text, 'BankTransaction', v_bank::text, 'allocation_recoded',
        'transaction_allocation 9b9e200d expense_category: 999 -> 970 (bank status coded unchanged)', 'System', now(), v_note);

      select coalesce(sum(abs(amount)),0) into v_pool from public.accounting_payment
       where resident_id = v_res and invoice_id is null and applied_to_invoice_id is null
         and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed'
         and coalesce(payment_kind,'care') = 'care' and (llc_id is null or llc_id = 'LLC-0001');
      if v_pool <> 0 then raise exception 'CB: cash on account still % after the refund', v_pool; end if;
      raise notice 'CB: refund % recorded for check 1899; cash on account 2660 -> 0', v_ref;
    end if;
  end;
exception when others then raise warning 'CB skipped: %', sqlerrm;
end;

begin  -- CM LLC-0012 (soft-delete 83eecdfc: QB sales receipt 6126 is the same $3,233.12 MasterCare money QB payment 4698 already applied)
  declare
    v_res  constant uuid := '54d3b119-d684-441f-a981-82111b8907a0';
    v_pay  constant uuid := '83eecdfc-96f5-4820-8f76-b1e56cc52a16';   -- QB-6126, on account
    v_real constant uuid := '623f5a14-649b-4a59-bceb-8919770859c7';   -- QB-4698, on 1138825-CMR
    v_inv  constant uuid := 'c007b80f-1ece-4467-9e06-d20348af34d4';   -- 1138825-CMR
    v_note constant text := 'per leadership decision 2026-12-26: QB sales receipt 6126 (bank-feed copy of the 06/2025 MasterCare bill pay) duplicates QB payment 4698, which already pays 1138825-CMR in full';
  begin
    if not (
      (select count(*) from public.accounting_payment where id = v_pay and resident_id = v_res and llc_id = 'LLC-0012'
         and amount = 3233.12 and invoice_id is null and applied_to_invoice_id is null and bank_transaction_id is null
         and qb_payment_id = '6126' and payment_date = '2025-06-24' and coalesce(status,'') = 'completed'
         and coalesce(is_soft_deleted,false) = false) = 1
      and (select count(*) from public.accounting_payment where id = v_real and invoice_id = v_inv and resident_id = v_res
         and amount = 3233.12 and qb_payment_id = '4698' and coalesce(is_soft_deleted,false) = false
         and coalesce(status,'') <> 'reversed') = 1
      and (select count(*) from public.accounting_invoice where id = v_inv and resident_id = v_res and total = 3233.12
         and amount_paid = 3233.12 and balance = 0 and status = 'paid' and voided_at is null) = 1
      and (select count(*) from public.bank_payment_match where payment_id = v_pay) = 0
      and (select count(*) from public.accounting_payment where cascaded_from_payment_id = v_pay) = 0
    ) then
      raise warning 'CM: payment 83eecdfc or 1138825-CMR no longer as read on 2026-12-27, skipped';
    else
      update public.accounting_payment
         set is_soft_deleted = true, soft_deleted_at = now(), soft_deleted_by = 'system',
             soft_deleted_reason = 'Duplicate: QB sales receipt 6126 is the same $3,233.12 06/2025 MasterCare money as QB payment 4698 on 1138825-CMR (leadership decision 2026-12-26)',
             updated_at = now()
       where id = v_pay and coalesce(is_soft_deleted,false) = false;
      if not found then raise exception 'CM: payment % not soft-deleted', v_pay; end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'Payment', v_pay::text, 'payment_voided',
              'is_soft_deleted: false -> true (3233.12, QB-6126, cash on account; no invoice touched)', 'System', now(), v_note);
      raise notice 'CM: 83eecdfc soft-deleted; cash on account 3233.12 -> 0';
    end if;
  end;
exception when others then raise warning 'CM skipped: %', sqlerrm;
end;

begin  -- EM LLC-0004 (soft-delete 639e7d6b: second hand-keyed copy of QB payment 5448, which pays 435075-EM)
  declare
    v_res  constant uuid := 'ac2edff0-cbb4-43b2-9d83-ed1ef0a969e8';
    v_pay  constant uuid := '639e7d6b-6a43-4d62-9f52-8faeea29663a';   -- on account, ref ACH, 2025-12-31
    v_real constant uuid := '2aa77232-858d-4a83-adea-3b50a1b5ff91';   -- on 435075-EM
    v_inv  constant uuid := '7bc50ef6-ba6c-48ae-a2ae-9686a53bfb43';   -- 435075-EM
    v_note constant text := 'per leadership decision 2026-12-26: QB shows one payment (5448, $2,432.40, 2025-12-31) for 435075; this hand-keyed copy has no QB counterpart';
  begin
    if not (
      (select count(*) from public.accounting_payment where id = v_pay and resident_id = v_res and llc_id = 'LLC-0004'
         and amount = 2432.40 and invoice_id is null and applied_to_invoice_id is null and bank_transaction_id is null
         and qb_payment_id is null and payment_date = '2025-12-31' and coalesce(status,'') = 'completed'
         and coalesce(is_soft_deleted,false) = false) = 1
      and (select count(*) from public.accounting_payment where id = v_real and invoice_id = v_inv and resident_id = v_res
         and amount = 2432.40 and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed') = 1
      and (select count(*) from public.accounting_invoice where id = v_inv and resident_id = v_res and total = 2432.40
         and amount_paid = 2432.40 and balance = 0 and status = 'paid' and voided_at is null) = 1
      and (select count(*) from public.bank_payment_match where payment_id = v_pay) = 0
      and (select count(*) from public.accounting_payment where cascaded_from_payment_id = v_pay) = 0
    ) then
      raise warning 'EM: payment 639e7d6b or 435075-EM no longer as read on 2026-12-27, skipped';
    else
      update public.accounting_payment
         set is_soft_deleted = true, soft_deleted_at = now(), soft_deleted_by = 'system',
             soft_deleted_reason = 'Duplicate: second hand-keyed copy of QB payment 5448 ($2,432.40, 2025-12-31), which already pays 435075-EM (leadership decision 2026-12-26)',
             updated_at = now()
       where id = v_pay and coalesce(is_soft_deleted,false) = false;
      if not found then raise exception 'EM: payment % not soft-deleted', v_pay; end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'Payment', v_pay::text, 'payment_voided',
              'is_soft_deleted: false -> true (2432.40, ref ACH, cash on account; no invoice touched)', 'System', now(), v_note);
      raise notice 'EM: 639e7d6b soft-deleted; cash on account 2432.40 -> 0';
    end if;
  end;
exception when others then raise warning 'EM skipped: %', sqlerrm;
end;

end $mig$;
