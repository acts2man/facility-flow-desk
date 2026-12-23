-- Recode the 15 linked Lyft/Uber ride charges from Transportation (240) to
-- Worker Advances (Repayable) (150), naming the worker on each line.
--
-- WHY. PR #1099 (migration 20261123193813_ride_advance_link) linked 15 company
-- card ride charges to the payroll deductions that collect them back from the
-- worker (staff_payroll_adjustment.ride_bank_transaction_id). It linked them but
-- did not recode them, so the books still say the homes bore $377.12 of
-- transportation cost that the workers are in fact repaying. Read on live
-- 2026-12-16: exactly 15 linked charges, one allocation each, all on 240 with no
-- worker, $377.12 in total.
--
-- WHAT THIS CHANGES, AND ONLY THIS. For each allocation of a linked charge:
--   expense_category_id -> category 150, staff_id -> the deduction's worker,
--   resident_id -> null. This is exactly what Expense Coding writes when an
--   accountant confirms a ride-advance suggestion (applyRideAdvance in
--   src/lib/rideAdvanceMatch.js). Amounts, homes, LLCs, notes, the bank
--   transaction, the deduction and every payout are untouched. No money moves.
--
-- WHAT READS IT. transaction_allocation has no triggers. Category 150 is not a
-- 1099 gift-card category, so naming the worker adds nothing to any 1099 total.
-- get_loan_schedule reads staff_loan, not allocations.
--
-- SAFETY. The update only touches allocations that are still exactly as read
-- (category 240, no worker), and the block refuses unless it finds the same 15
-- rows and $377.12. A replay (already recoded) finds 0 rows and does nothing.
-- Rollback: supabase/rollbacks/20261216031000_rollback_ride_advance_recode_worker_advances.sql

do $$
declare
  v_150 uuid;
  v_240 uuid;
  v_n int;
  v_amt numeric;
begin
  select id into v_150 from public.expense_category where code = '150' and active;
  select id into v_240 from public.expense_category where code = '240' and active;
  if v_150 is null or v_240 is null then
    raise exception 'ride advance recode: category 150 or 240 not found';
  end if;

  select count(*), coalesce(sum(ta.amount), 0) into v_n, v_amt
    from public.staff_payroll_adjustment a
    join public.transaction_allocation ta on ta.bank_transaction_id = a.ride_bank_transaction_id
   where ta.expense_category_id = v_240 and ta.staff_id is null;

  if v_n = 0 then
    raise notice 'ride advance recode: nothing to recode (already done)';
    return;
  end if;
  if v_n <> 15 or v_amt <> 377.12 then
    raise exception 'ride advance recode: expected 15 rows / 377.12, found % / %', v_n, v_amt;
  end if;

  update public.transaction_allocation ta
     set expense_category_id = v_150,
         staff_id = a.staff_id,
         resident_id = null
    from public.staff_payroll_adjustment a
   where ta.bank_transaction_id = a.ride_bank_transaction_id
     and ta.expense_category_id = v_240
     and ta.staff_id is null;

  get diagnostics v_n = row_count;
  if v_n <> 15 then
    raise exception 'ride advance recode: updated % rows, expected 15', v_n;
  end if;
end
$$;
