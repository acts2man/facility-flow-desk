-- Record one worker's 11/18/2026 Wells Fargo Direct Pay payout that never reached the CRM.
--
-- Bank line (Golden Legacy Elderly Care, LLC-0004, Wells Fargo account a8aaa20a):
--   2026-11-18, $2,000.00, "Pay period 10/31/26-11/13/26 Payout day 11/20", Tran ID DPAAAWPRWC.
-- The Direct Pay summary screen shows this payment went to this worker (leadership, 2026-12-26).
-- The worker has 9 approved, unpaid time reports in 10/31-11/13 at $200/day ($1,800). The
-- extra $200 is the 11/9 day, whose time report was rejected; leadership decided 2026-12-27
-- it stays paid and is not taken back. It is recorded as an applied $200 addition so the
-- payment adds up: gross $1,800 (9 days) + $200 addition = $2,000 net.
--
-- Same rows record_contractor_payment() writes (it cannot run here: it needs a payroll login):
--   one staff_payroll_adjustment (applied), one check_register row (contractor, ACH),
--   one contractor_payment covering the 9 time reports, and the 9 time reports set to paid.
-- The bank line itself is left as it is, like this worker's other payouts.
--
-- Guards: no-op with a WARNING unless the bank line, the 9 approved unpaid time reports and
-- the rejected 11/9 report are exactly as described, and nothing with this tran ID exists yet.

do $mig$
declare
  c_staff    constant uuid    := 'fd8dddf4-ea4c-480b-8ada-8cac368a7c62';
  c_bank_tx  constant uuid    := '89300d3b-05ae-43a1-a93c-9388077c57ed';
  c_bank     constant uuid    := 'a8aaa20a-1d1b-4f03-9470-524bf3fa2751';
  c_llc      constant text    := 'LLC-0004';
  c_fac      constant uuid    := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  c_ref      constant text    := 'DPAAAWPRWC';
  c_pay_date constant date    := '2026-11-18';
  c_ps       constant date    := '2026-10-31';
  c_pe       constant date    := '2026-11-13';
  c_rate     constant numeric := 200;
  c_tcs      constant uuid[]  := array[
    'aa503c09-5765-4498-85de-311aff643e02', -- 11/02
    '48607414-23ab-4a20-999d-f4adc4d8ef89', -- 11/03
    '6febd051-412e-4a9b-a2b9-217bf6e83078', -- 11/04
    'c4670583-2b1b-4477-991c-1238f1c5f94a', -- 11/06
    '4130f677-d125-46bd-853a-da0835ebf51d', -- 11/07
    'fe034156-83c5-440f-827c-91ad694ac8dc', -- 11/08
    'c731f622-cb01-47af-aa33-40bfc49a4783', -- 11/10
    '0d75c7ea-ab8b-46f8-9d68-287d8349ae65', -- 11/11
    '8166a36a-e0a7-4183-9617-da97393b98f9'  -- 11/12
  ]::uuid[];
  c_tc_nov9  constant uuid    := '00bdbe90-43c2-4b08-a251-aa7c5848e9d4';
  v_worker   text;
  v_vendor   uuid;
  v_cat      uuid;
  v_memo     text;
  v_n        int;
  v_days     numeric;
  v_adj_id   uuid;
  v_check_id uuid;
  v_pay_id   uuid;
begin
  if not exists (select 1 from bank_transaction b
                  where b.id = c_bank_tx and b.bank_account_id = c_bank and b.llc_id = c_llc
                    and b.transaction_date = c_pay_date and b.amount = 2000
                    and b.direction = 'debit' and b.description ilike '%' || c_ref || '%') then
    raise warning 'record_nov18_payout: bank line not as expected; nothing changed';
    return;
  end if;

  if exists (select 1 from contractor_payment where reference = c_ref)
     or exists (select 1 from check_register where check_number = c_ref) then
    raise notice 'record_nov18_payout: a payment with reference % already exists; nothing changed', c_ref;
    return;
  end if;

  select count(*), coalesce(sum(t.pay_days), 0) into v_n, v_days
    from timecard t
   where t.id = any(c_tcs) and t.staff_id = c_staff and t.status = 'approved'
     and t.contractor_payment_id is null and t.facility_id = c_fac
     and t.work_date between c_ps and c_pe
     and coalesce(t.pay_code, 'regular') = 'regular' and coalesce(t.is_time_off, false) = false;
  if v_n <> 9 or v_days <> 9 then
    raise warning 'record_nov18_payout: expected 9 approved unpaid time reports (9 days), found % (% days); nothing changed', v_n, v_days;
    return;
  end if;

  if not exists (select 1 from timecard t where t.id = c_tc_nov9 and t.staff_id = c_staff
                    and t.work_date = '2026-11-09' and t.status = 'rejected'
                    and t.contractor_payment_id is null) then
    raise warning 'record_nov18_payout: 11/9 time report is no longer rejected/unpaid; nothing changed';
    return;
  end if;

  select nullif(btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), '')
    into v_worker from staff s where s.id = c_staff;
  select v.id into v_vendor from vendor v where v.staff_id = c_staff
   order by (coalesce(v.is_active, v.active, true)) desc, v.created_at limit 1;
  v_cat  := public.payments_ui_category_id('contractor_payout');
  v_memo := public.payout_check_memo(v_worker, c_ps, c_pe, c_llc,
              'WF Direct Pay tran ID ' || c_ref, public.staff_is_administrator(c_staff));

  insert into staff_payroll_adjustment
    (staff_id, period_start, period_end, adjustment_type, amount, description, approved_by,
     llc_id, applied, applied_at, taxable_1099, service_date)
  values
    (c_staff, c_ps, c_pe, 'addition', 200,
     '11/9 day paid in the 11/18 bank payment although its time report was rejected; not taken back (leadership decision 2026-12-27)',
     'Leadership', c_llc, true, now(), true, '2026-11-09')
  returning id into v_adj_id;

  insert into check_register
    (check_number, bank_account_id, llc_id, vendor_id, category_id, amount, check_date,
     memo, status, method, allocations, check_type)
  values
    (c_ref, c_bank, c_llc, v_vendor, v_cat, 2000, c_pay_date, v_memo, 'outstanding', 'ach',
     jsonb_build_array(jsonb_build_object('facility_id', c_fac, 'expense_category_id', v_cat,
       'resident_id', null, 'amount', 2000, 'notes', '')),
     'contractor')
  returning id into v_check_id;

  insert into contractor_payment
    (staff_id, vendor_id, llc_id, facility_id, period_start, period_end, pay_date,
     method, reference, bank_account_id, days, rate, gross, adjustments_total,
     loan_deduction, net_amount, payment_type, taxable_1099, check_register_id,
     status, source, notes, entered_by, covered_timecard_ids, applied_adjustment_ids)
  values
    (c_staff, v_vendor, c_llc, c_fac, c_ps, c_pe, c_pay_date,
     'ach', c_ref, c_bank, 9, c_rate, 1800, 200,
     0, 2000, 'contractor_payout', true, v_check_id,
     'recorded', 'manual',
     'Recorded 2026-12-27 from the Wells Fargo Direct Pay screen and bank line ' || c_bank_tx
       || ' (tran ID ' || c_ref || '). 9 approved days at $200 plus $200 for the rejected 11/9 day, kept as paid (leadership decision).',
     'System (bank reconciliation)', c_tcs, array[v_adj_id])
  returning id into v_pay_id;

  update timecard set status = 'paid'
   where id = any(c_tcs) and status = 'approved' and contractor_payment_id = v_pay_id;
  get diagnostics v_n = row_count;
  if v_n <> 9 then
    raise exception 'record_nov18_payout: expected to mark 9 time reports paid, marked %', v_n;
  end if;

  -- Link (not approve) the rejected 11/9 report to this payment, so a later re-approval
  -- cannot pay that day a second time. Its status stays 'rejected'.
  update timecard set contractor_payment_id = v_pay_id
   where id = c_tc_nov9 and status = 'rejected' and contractor_payment_id is null;

  raise notice 'record_nov18_payout: payment % check % adjustment % (9 time reports paid)', v_pay_id, v_check_id, v_adj_id;
end
$mig$;
