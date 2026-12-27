do $mig$
declare r jsonb;
begin
-- ===== Q150 (batch 3): ASC check 7540, $14,262.00, dated 2026-05-28, cashed and not deposited =====
-- Pays 275-WB $6,006.00 (WB, LLC-0001), 229-JW $5,760.00 and 286-JW $2,496.00 (JW, LLC-0001).
-- per leadership decision 2026-12-27. Actor 'System'. No bank row is touched. Nothing is deleted.
-- Switch c_move_225: true = the 2.25 ASC overpayment row on 286-JW goes to cash on account (ASC), as QuickBooks holds it
-- (unapplied on QB payments 6594, 6841, 6851, 6986, 7034, 7214, 7383 at 0.25 each and QB payment 6200 at 0.50).
-- false = the 2.25 row is left exactly as it is, and 286-JW ends at amount_paid 2498.25, balance -2.25.
begin  -- WB/JW LLC-0001 (check 7540 cash not deposited; 286-JW credit memo removed)
  declare
    c_move_225 constant boolean := true;
    v_res_jw  constant uuid := '4e959a76-de9b-42ea-819f-0dd4fabc81a8';
    v_res_wb  constant uuid := 'b6bd6439-4e14-4898-a95f-609c4a7a0299';
    v_inv_275 constant uuid := '5bf05fd6-b179-402c-afb5-c29b3fcdb57d';
    v_inv_229 constant uuid := 'd258d71c-3332-466f-bf16-8fdfd7f3bd14';
    v_inv_286 constant uuid := 'e79a1001-6d82-4d35-8537-2be38cef4544';
    v_cm      constant uuid := 'a300cd3b-716b-4062-9b52-4a442a580859';
    v_pay_275 constant uuid := '6509a234-523c-4cc4-85b4-fa6ad4c71c05';
    v_pay_229 constant uuid := '21a61121-9c87-497d-888e-81a18d8fcfa9';
    v_pay_286 constant uuid := '8bf3b3f5-409c-417b-ab15-89f8f7ae63cf';
    v_pay_225 constant uuid := '052fcacd-4435-438a-bc9f-e902e6076a3a';
    v_asc     constant uuid := '56c79940-9718-4031-9f38-6e6f1ab00283';
    v_calaim  constant uuid := '08387c6a-d02c-4b7f-88ba-813a84d5898f';
    v_note    constant text := 'per leadership decision 2026-12-27 (Q150): ASC check 7540 ($14,262.00, 2026-05-28) was cashed, not deposited';
    v_stamp   constant text := 'CASH NOT DEPOSITED — cashed by (not recorded: who took the cash is not known) — Home #20 Abounding Peace Elderly Care II — 2026-05-28 — marked 2026-12-27 per leadership decision: ASC check 7540 ($14,262.00) paid 275-WB 6,006.00, 229-JW 5,760.00 and 286-JW 2,496.00 and was cashed, not deposited';
    v_paid numeric(12,2); v_bal numeric(12,2); v_old_note text;
  begin
    if not (
      -- the three check-7540 rows, exactly as read on 2026-12-27
      (select count(*) from public.accounting_payment where id = v_pay_275 and resident_id = v_res_wb and invoice_id = v_inv_275 and llc_id = 'LLC-0001'
         and payer_alias_id = v_calaim and amount = 6006.00 and payment_date = '2026-05-28' and method = 'check' and reference_number = '7540'
         and bank_transaction_id is null and coalesce(cash_not_deposited,false) = false and cash_taken_by is null and cash_disposition is null
         and coalesce(is_soft_deleted,false) = false and status = 'completed' and payment_kind = 'care') = 1
      and (select count(*) from public.accounting_payment where id = v_pay_229 and resident_id = v_res_jw and invoice_id = v_inv_229 and llc_id = 'LLC-0001'
         and payer_alias_id = v_asc and amount = 5760.00 and payment_date = '2026-03-20' and method = 'other' and reference_number is null
         and bank_transaction_id is null and coalesce(cash_not_deposited,false) = false and cash_taken_by is null and cash_disposition is null
         and coalesce(is_soft_deleted,false) = false and status = 'completed' and payment_kind = 'care' and notes is null) = 1
      and (select count(*) from public.accounting_payment where id = v_pay_286 and resident_id = v_res_jw and invoice_id = v_inv_286 and llc_id = 'LLC-0001'
         and payer_alias_id = v_asc and amount = 2496.00 and payment_date = '2026-04-20' and method = 'other' and reference_number is null
         and bank_transaction_id is null and coalesce(cash_not_deposited,false) = false and cash_taken_by is null and cash_disposition is null
         and coalesce(is_soft_deleted,false) = false and status = 'completed' and payment_kind = 'care' and notes is null) = 1
      -- the 2.25 row
      and (select count(*) from public.accounting_payment where id = v_pay_225 and resident_id = v_res_jw and invoice_id = v_inv_286 and llc_id = 'LLC-0001'
         and payer_alias_id is null and amount = 2.25 and payment_date = '2025-10-10' and method = 'ach' and coalesce(reference_number,'') = ''
         and bank_transaction_id is null and coalesce(cash_not_deposited,false) = false
         and coalesce(is_soft_deleted,false) = false and status = 'completed' and payment_kind = 'care') = 1
      -- nothing else lives on the three invoices, and no cash split exists yet
      and (select count(*) from public.accounting_payment where invoice_id in (v_inv_275, v_inv_229, v_inv_286)
             and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed') = 4
      and not exists (select 1 from public.payment_allocation where payment_id in (v_pay_275, v_pay_229, v_pay_286, v_pay_225))
      -- the invoices
      and (select count(*) from public.accounting_invoice where id = v_inv_275 and number = '275-WB' and total = 6006.00 and amount_paid = 6006.00
             and credits_applied = 0 and write_offs_applied = 0 and balance = 0 and status = 'paid' and coalesce(is_soft_deleted,false) = false) = 1
      and (select count(*) from public.accounting_invoice where id = v_inv_229 and number = '229-JW' and total = 5760.00 and amount_paid = 5760.00
             and credits_applied = 0 and write_offs_applied = 0 and balance = 0 and status = 'paid' and coalesce(is_soft_deleted,false) = false) = 1
      and (select count(*) from public.accounting_invoice where id = v_inv_286 and number = '286-JW' and total = 2496.00 and amount_paid = 398.25
             and credits_applied = 2097.75 and write_offs_applied = 0 and balance = 0 and status = 'paid' and coalesce(is_soft_deleted,false) = false) = 1
      -- the one credit memo behind the 2097.75, and no other credit pointing at 286-JW
      and (select count(*) from public.accounting_invoice where id = v_cm and number = 'LLC0001-INV-2026-0169' and resident_id = v_res_jw
             and invoice_type = 'credit_memo' and status = 'credit_memo' and total = -2097.75 and balance = -2097.75
             and applied_to_invoice_id = v_inv_286 and voided_at is null and coalesce(is_soft_deleted,false) = false) = 1
      and (select count(*) from public.accounting_invoice where applied_to_invoice_id = v_inv_286) = 1
      -- the cash split rules in force must total 100 (the split trigger refuses otherwise)
      and (select coalesce(sum(pct),0) from public.cash_allocation_rule where active
             and (now() at time zone 'America/Los_Angeles')::date between effective_from and coalesce(effective_to,'infinity'::date)) = 100
    ) then
      raise warning 'Q150 WB/JW: payments, invoices or the credit memo no longer as read on 2026-12-27, skipped';
    else
      -- 1. 275-WB payment: already check 7540 / 2026-05-28; mark cash not deposited (who: left empty)
      select notes into v_old_note from public.accounting_payment where id = v_pay_275;
      update public.accounting_payment
         set cash_not_deposited = true, cash_taken_by = null, cash_disposition = null,
             notes = v_stamp || ' — ' || v_old_note
       where id = v_pay_275;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res_wb::text, 'Payment', v_pay_275::text, 'payment_cash_not_deposited',
              'cash_not_deposited: false -> true; cash_taken_by: null -> null (not known); cash_disposition: null -> null; notes: cash stamp prepended; reference_number 7540 and payment_date 2026-05-28 unchanged',
              'System', now(), v_note || '; 275-WB 6,006.00');

      -- 2. 229-JW payment: check 7540, 2026-05-28, cash not deposited
      update public.accounting_payment
         set method = 'check', reference_number = '7540', payment_date = '2026-05-28',
             cash_not_deposited = true, cash_taken_by = null, cash_disposition = null, notes = v_stamp
       where id = v_pay_229;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res_jw::text, 'Payment', v_pay_229::text, 'payment_cash_not_deposited',
              'method: other -> check; reference_number: null -> 7540; payment_date: 2026-03-20 -> 2026-05-28; cash_not_deposited: false -> true; cash_taken_by: null -> null (not known); notes: null -> cash stamp',
              'System', now(), v_note || '; 229-JW 5,760.00 (QB payment 8035)');

      -- 3. 286-JW payment: check 7540, 2026-05-28, cash not deposited
      update public.accounting_payment
         set method = 'check', reference_number = '7540', payment_date = '2026-05-28',
             cash_not_deposited = true, cash_taken_by = null, cash_disposition = null, notes = v_stamp
       where id = v_pay_286;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res_jw::text, 'Payment', v_pay_286::text, 'payment_cash_not_deposited',
              'method: other -> check; reference_number: null -> 7540; payment_date: 2026-04-20 -> 2026-05-28; cash_not_deposited: false -> true; cash_taken_by: null -> null (not known); notes: null -> cash stamp',
              'System', now(), v_note || '; 286-JW 2,496.00 (QB payment 8036)');

      -- 4. Void the credit memo LLC0001-INV-2026-0169 (-2097.75, "invoice was not prorated"). QB invoice 286 carries no credit:
      --    it is 2,496.00 paid in full by QB payment 8036. applied_to_invoice_id stays as history so the memo is never offered as a credit.
      update public.accounting_invoice
         set status = 'void', balance = 0, voided_at = now(), voided_by_email = 'system',
             void_reason = 'per leadership decision 2026-12-27 (Q150): 286-JW was already billed prorated (04/10-04/23, 2,496.00) and ASC paid it in full on check 7540; the 2,097.75 credit is removed'
       where id = v_cm;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res_jw::text, 'Invoice', v_cm::text, 'void',
              'status: credit_memo -> void; balance: -2097.75 -> 0; voided_at: null -> now; voided_by_email: null -> system; applied_to_invoice_id kept (286-JW)',
              'System', now(), v_note || '; credit memo LLC0001-INV-2026-0169 voided');

      -- 5. The 2.25 ASC overpayment row: off 286-JW, onto ASC cash on account (switch c_move_225)
      if c_move_225 then
        update public.accounting_payment
           set invoice_id = null, payer_alias_id = v_asc,
               notes = notes || ' | 2026-12-27 per leadership decision (Q150): moved off 286-JW to ASC cash on account. QuickBooks holds this 2.25 as unapplied ASC credit (0.25 on each of QB payments 6594, 6841, 6851, 6986, 7034, 7214, 7383 and 0.50 on QB payment 6200); it never paid 286-JW.'
         where id = v_pay_225;
        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        values (v_res_jw::text, 'Payment', v_pay_225::text, 'payment_moved_on_account',
                'invoice_id: ' || v_inv_286::text || ' (286-JW) -> null; payer_alias_id: null -> ' || v_asc::text || ' (ASC); amount 2.25 and payment_date 2025-10-10 unchanged',
                'System', now(), v_note || '; 2.25 ASC overpayment held on account as in QuickBooks');
      end if;

      -- 6. Recompute 286-JW from its live care payments, with the credit taken off
      select coalesce(sum(amount),0) into v_paid from public.accounting_payment
       where invoice_id = v_inv_286 and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed' and coalesce(payment_kind,'care') = 'care';
      v_bal := round(2496.00 - v_paid - 0 - 0, 2);
      update public.accounting_invoice
         set credits_applied = 0, amount_paid = v_paid, balance = v_bal,
             status = case when v_bal <= 0 then 'paid' else 'open' end
       where id = v_inv_286;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res_jw::text, 'Invoice', v_inv_286::text, 'invoice_recompute',
              'credits_applied: 2097.75 -> 0; amount_paid: 398.25 -> ' || v_paid::text || '; balance: 0.00 -> ' || v_bal::text || '; status: paid -> ' || case when v_bal <= 0 then 'paid' else 'open' end,
              'System', now(), v_note || '; 286-JW recomputed from live payments after the credit memo was voided');

      -- 7. End-state checks (any failure undoes this whole block and raises only a warning)
      if (select count(*) from public.accounting_payment where id in (v_pay_275, v_pay_229, v_pay_286)
            and cash_not_deposited and cash_taken_by is null and cash_disposition is null and method = 'check'
            and reference_number = '7540' and payment_date = '2026-05-28' and bank_transaction_id is null
            and notes like 'CASH NOT DEPOSITED%') <> 3 then
        raise exception 'end check: check 7540 payment rows not as intended';
      end if;
      if (select sum(amount) from public.accounting_payment where id in (v_pay_275, v_pay_229, v_pay_286)) <> 14262.00 then
        raise exception 'end check: check 7540 rows do not add to 14262.00';
      end if;
      if exists (select 1 from (select p.id, p.amount, coalesce(sum(a.amount),0) s, count(a.id) n
                                  from public.accounting_payment p left join public.payment_allocation a on a.payment_id = p.id
                                 where p.id in (v_pay_275, v_pay_229, v_pay_286) group by p.id, p.amount) x
                  where x.s <> x.amount or x.n = 0) then
        raise exception 'end check: cash split rows missing or not equal to the payment';
      end if;
      if (select count(*) from public.accounting_invoice where id = v_cm and status = 'void' and balance = 0 and voided_at is not null) <> 1 then
        raise exception 'end check: credit memo not voided';
      end if;
      if (select count(*) from public.accounting_invoice where id in (v_inv_275, v_inv_229) and status = 'paid' and balance = 0
            and amount_paid = total and credits_applied = 0) <> 2 then
        raise exception 'end check: 275-WB / 229-JW moved';
      end if;
      if c_move_225 then
        if (select count(*) from public.accounting_invoice where id = v_inv_286 and amount_paid = 2496.00 and credits_applied = 0
              and write_offs_applied = 0 and balance = 0 and status = 'paid') <> 1 then
          raise exception 'end check: 286-JW not 2496.00 paid, balance 0';
        end if;
        if (select count(*) from public.accounting_payment where id = v_pay_225 and invoice_id is null and payer_alias_id = v_asc and amount = 2.25
              and coalesce(is_soft_deleted,false) = false) <> 1 then
          raise exception 'end check: 2.25 row not on account';
        end if;
      else
        if (select count(*) from public.accounting_invoice where id = v_inv_286 and amount_paid = 2498.25 and credits_applied = 0
              and balance = -2.25 and status = 'paid') <> 1 then
          raise exception 'end check: 286-JW not 2498.25 / -2.25';
        end if;
      end if;
      if exists (select 1 from public.accounting_payment where id in (v_pay_275, v_pay_229, v_pay_286, v_pay_225) and bank_transaction_id is not null) then
        raise exception 'end check: a bank link appeared';
      end if;
      raise notice 'Q150 WB/JW: check 7540 rows marked cash not deposited, credit memo 0169 voided, 286-JW amount_paid % balance %', v_paid, v_bal;
    end if;
  end;
exception when others then raise warning 'Q150 WB/JW skipped: %', sqlerrm;
end;
end $mig$;
