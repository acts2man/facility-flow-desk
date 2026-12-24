-- Data fix (one worker, one check): a $300 bonus check was entered in the Check
-- Register only (#1402, 12/23/2026, Legacy Senior Care LLC / LLC-0007, Wells Fargo,
-- category 320 Contract Labor, check_type 'payment'). A register row of type
-- 'payment' is not counted by form_1099_report_rows() (its register branch reads
-- check_type = 'contractor' only), and it does not show in the worker's Payout
-- History. Bonuses belong in the payouts ledger.
--
-- This adds ONE contractor_payment row (payment_type 'bonus', taxable_1099 true)
-- LINKED to that existing register row, the same way bonus checks #223 and #1204
-- were logged on 2026-10-07/08. No second check row is written and the register row
-- is not changed. idx_contractor_payment_register_once makes a second link
-- impossible; the guard below also skips if the row is already linked.
--
-- The two voided copies of #1402 entered the same day are left as they are.
-- Attributed to "Leadership".
--
-- Proof: same block run on live inside a transaction ending in RAISE EXCEPTION
-- (rolled back): one row inserted; 2026 1099 total for the worker went up by
-- exactly 300.00 under LLC-0007; nothing else changed.
do $$
declare
  c_register constant uuid := 'b775692b-da09-4550-834e-d528802459e1'; -- check #1402, $300, 12/23/2026
  c_staff    constant uuid := 'c54d6a46-3c33-4933-87b4-d1d04a1c0d1e';
  c_vendor   constant uuid := '8dcd5cc9-e101-49e9-b46b-c4aaaeaa2fd7';
  c_bank     constant uuid := '506ac505-be1d-4248-91dd-f2256e2b17ef'; -- Wells Fargo, LLC-0007
  r public.check_register%rowtype;
begin
  select * into r from public.check_register where id = c_register;

  if not found
     or r.status is not distinct from 'void'
     or r.amount is distinct from 300
     or r.check_number is distinct from '1402'
     or r.check_date is distinct from '2026-12-23'
     or r.llc_id is distinct from 'LLC-0007'
     or r.vendor_id is distinct from c_vendor
     or r.bank_account_id is distinct from c_bank then
    raise notice 'skip: check #1402 register row is not as expected';
    return;
  end if;

  if exists (select 1 from public.contractor_payment where check_register_id = c_register) then
    raise notice 'skip: check #1402 is already linked to a payout';
    return;
  end if;

  if exists (select 1 from public.contractor_payment
              where staff_id = c_staff and payment_type = 'bonus' and status <> 'voided'
                and net_amount = 300 and pay_date between '2026-12-15' and '2026-12-31') then
    raise notice 'skip: a $300 bonus near this date is already recorded for this worker';
    return;
  end if;

  insert into public.contractor_payment
    (staff_id, vendor_id, llc_id, facility_id, payment_type, method, reference,
     pay_date, gross, net_amount, adjustments_total, loan_deduction,
     bank_account_id, check_register_id, taxable_1099, status, source,
     entered_by, notes)
  values
    (c_staff, c_vendor, 'LLC-0007', '2e08ac8e-735f-421e-a2ed-3ee02fe905a7', 'bonus', 'check', '1402',
     '2026-12-23', 300, 300, 0, 0,
     c_bank, c_register, true, 'recorded', 'manual',
     'Leadership',
     'Bonus check #1402 ($300), home #6, dated 12/23/26, Legacy Senior Care LLC Wells Fargo. Entered in the Check Register first; logged as a 1099 payout and linked to that register row.');

  raise notice 'linked bonus check #1402 to the payouts ledger';
end $$;
