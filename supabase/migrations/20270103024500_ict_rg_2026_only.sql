-- Intercompany transfer for resident R.G. (#15, LLC-0012 Vita Bella -> LLC-0001 Abounding Peace):
-- change the amount from $31,116.13 (Aug 2024 - Jun 2026, from old QuickBooks notes) to $7,000.00,
-- the 2026 part still owed. Leadership decision 2026-12-30.
--
-- How $7,000.00 is reached (read from the live bank lines 2026-12-30):
--   seven $1,400.00 rent deposits into the Vita Bella account, 2026-01-02 .. 2026-07-02 = $9,800.00
--   less two $1,400.00 transfers Vita Bella already sent to Abounding Peace on 2026-08-13 = $2,800.00
--   = $7,000.00. The 2024-2025 part (about $22,716.13) is not being moved.
--
-- The $7,000.00 was sent 2026-12-30 as two Wells Fargo Direct Pay payments from Vita Bella (...3856)
-- to Abounding Peace (...2233), because of the bank's $5,000 a day limit:
--   $5,000.00 sent 12/31, pay-by 01/04/27;  $2,000.00 sent 01/04, pay-by 01/06/27.
-- So, like the "Sent in more than one deposit" option: the existing row becomes $5,000.00 in transit,
-- started 2026-12-30, expected 2027-01-04; one new row for $2,000.00 in transit, expected 2027-01-06.
-- The transit-task trigger opens a "Confirm arrived" task per row. No payment is posted.
--
-- Guarded: no-op unless that row is still pending at $31,116.13 with no payment.
-- Writes intercompany_transfer, billing_audit_log (and, through existing triggers, task / task_event) only.

do $$
declare
  v_row public.intercompany_transfer%rowtype;
  v_new uuid;
  v_reason text;
  v_ref constant text := 'ICT 2026 rent deposited to Vita Bella (Jan-Jul 2026, less 8/13 transfers)';
begin
  select * into v_row from public.intercompany_transfer
   where id = '938c3b8b-3bab-4e6b-8b94-242fc1d46b73'
     and status = 'pending' and amount = 31116.13 and confirmed_payment_id is null
   for update;
  if not found then
    raise notice 'ict_rg_2026_only: transfer is not pending at $31,116.13; nothing changed';
    return;
  end if;

  v_reason := 'Changed to 2026 only (Leadership, 2026-12-30). Seven $1,400.00 rent deposits reached the '
               || 'Vita Bella account from 01/02/2026 to 07/02/2026 ($9,800.00). Vita Bella already sent '
               || '$2,800.00 of it to Abounding Peace on 08/13/2026 (two $1,400.00 transfers), leaving '
               || '$7,000.00 to move. The resident lives at #15 Abounding Peace, so LLC-0001 earned it. '
               || 'The 2024-2025 deposits from the old QuickBooks notes (earlier figure $31,116.13) are not '
               || 'being moved. Sent 12/30/2026 in two deposits (bank $5,000 a day limit). Earlier reason: '
               || coalesce(v_row.reason, '');

  update public.intercompany_transfer
     set amount = 5000.00,
         reference = v_ref || ' (deposit 1 of 2)',
         reason = v_reason,
         status = 'in_transit',
         from_bank_account_id = 'a7248487-363e-44e6-a4c4-7f896c7a7d62',
         to_bank_account_id = '5b6f8a16-6d87-4598-aade-d92d8cf294ee',
         transfer_started_date = date '2026-12-30',
         expected_by = date '2027-01-04'
   where id = v_row.id;

  insert into public.intercompany_transfer
    (from_llc_id, to_llc_id, resident_id, invoice_id, amount, expected_by, reference, reason, reason_id,
     from_bank_account_id, to_bank_account_id, check_deposit_id, status, payment_method, created_by_email,
     transfer_started_date)
  values
    (v_row.from_llc_id, v_row.to_llc_id, v_row.resident_id, v_row.invoice_id, 2000.00, date '2027-01-06',
     v_ref || ' (deposit 2 of 2)', v_reason, v_row.reason_id,
     'a7248487-363e-44e6-a4c4-7f896c7a7d62', '5b6f8a16-6d87-4598-aade-d92d8cf294ee', v_row.check_deposit_id,
     'in_transit', coalesce(v_row.payment_method, 'intercompany'), v_row.created_by_email, date '2026-12-30')
  returning id into v_new;

  insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, notes, performed_by, performed_at)
  values
    (v_row.resident_id::text, 'IntercompanyTransfer', v_row.id::text, 'intercompany_transfer_amount_changed',
     'Amount $31,116.13 -> $7,000.00 (2026 only: $9,800.00 deposited Jan-Jul 2026 less $2,800.00 sent 08/13/2026). '
       || '2024-2025 part not moved. Sent in 2 deposits: $5,000.00 due 2027-01-04, $2,000.00 due 2027-01-06 '
       || '(new transfer ' || v_new || '), both in transit, started 2026-12-30.',
     'System', now());
end;
$$;
