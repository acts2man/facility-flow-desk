-- Intercompany transfer 14efa8a7-749d-41a9-a1f9-0e429e8fd561 ($5,282.00, LLC-0009 Loving Legacy (...4996)
-- -> LLC-0001 Abounding Peace (...2233), ref "ICT LLC0001-INV-2026-0048 Banya") is being sent as two
-- Wells Fargo Direct Pay payments because of the bank's $5,000 a day limit (scheduled 2026-12-30):
--   $5,000.00 sent 12/31, pay-by 01/04/27;  $282.00 sent 01/04, pay-by 01/05/27.
-- This does what the new "Sent in more than one deposit" option on the Transfer dialog does:
--   * the existing row keeps $5,000.00, becomes in transit, started 2026-12-30, expected 2027-01-04;
--   * one new row for $282.00 (same companies, accounts, resident, invoice, reason), in transit,
--     started 2026-12-30, expected 2027-01-05.
-- The total moving between the companies is unchanged ($5,282.00). No payment is posted; each row is
-- confirmed on its own when it lands. The transit-task trigger opens a "Confirm arrived" task per row.
-- No-op unless the row is still pending at $5,282.00 with no payment.
-- Writes intercompany_transfer, billing_audit_log (and, through existing triggers, task / task_event) only.

do $$
declare
  v_src public.intercompany_transfer%rowtype;
  v_new uuid;
begin
  select * into v_src from public.intercompany_transfer
   where id = '14efa8a7-749d-41a9-a1f9-0e429e8fd561'
     and status = 'pending' and amount = 5282 and confirmed_payment_id is null
   for update;
  if not found then
    raise notice 'ict_banya_two_deposits: transfer is not pending at $5,282.00; nothing changed';
    return;
  end if;

  update public.intercompany_transfer
     set amount = 5000.00,
         reference = coalesce(nullif(btrim(v_src.reference), '') || ' ', '') || '(deposit 1 of 2)',
         status = 'in_transit',
         transfer_started_date = date '2026-12-30',
         expected_by = date '2027-01-04'
   where id = v_src.id;

  insert into public.intercompany_transfer
    (from_llc_id, to_llc_id, resident_id, invoice_id, amount, expected_by, reference, reason, reason_id,
     from_bank_account_id, to_bank_account_id, check_deposit_id, status, payment_method, created_by_email,
     transfer_started_date)
  values
    (v_src.from_llc_id, v_src.to_llc_id, v_src.resident_id, v_src.invoice_id, 282.00, date '2027-01-05',
     coalesce(nullif(btrim(v_src.reference), '') || ' ', '') || '(deposit 2 of 2)', v_src.reason, v_src.reason_id,
     v_src.from_bank_account_id, v_src.to_bank_account_id, v_src.check_deposit_id, 'in_transit',
     coalesce(v_src.payment_method, 'intercompany'), v_src.created_by_email, date '2026-12-30')
  returning id into v_new;

  insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, notes, performed_by, performed_at)
  values
    (v_src.resident_id::text, 'IntercompanyTransfer', v_src.id::text, 'intercompany_transfer_split',
     '$5,282.00 LLC-0009 -> LLC-0001 split into 2 deposits (bank $5,000 a day limit): $5,000.00 due 2027-01-04, '
       || '$282.00 due 2027-01-05 (new transfer ' || v_new || '). Both marked in transit, started 2026-12-30.',
     'System', now());
end;
$$;
