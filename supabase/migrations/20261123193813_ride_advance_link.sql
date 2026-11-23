-- ============================================================================
-- Lyft/Uber ride advances: link the bank charge to the payroll deduction
-- ============================================================================
-- WHAT THIS IS FOR
-- When a care home orders a Lyft or Uber for a caregiver, the ride is paid on a
-- company card. That is not a Transportation expense of the home's: the worker
-- agreed to repay it, so the money is a REPAYABLE ADVANCE to that worker
-- (expense_category code 150, "Worker Advances (Repayable)"), and it comes back
-- out of their next payout as a staff_payroll_adjustment deduction.
--
-- Until now the two halves were never joined. The charge was coded to
-- Transportation (240) with no worker on it, the deduction sat on the payroll
-- row, and nothing recorded that they were the same $20.92. This column is that
-- record.
--
-- WHAT IT DOES NOT DO
-- No money moves. This migration adds one nullable column, one index, and fills
-- the column in for matches that have already been reviewed by hand. It writes
-- no payment, no allocation, no check register row and NO intercompany transfer
-- (the LLC whose card was charged books the charge, and the LLC that runs the
-- payroll takes the deduction; those are usually different companies and that
-- asymmetry is deliberate and left alone).
--
-- WHY A LINK COLUMN RATHER THAN A JOIN ON AMOUNT + DATE
-- The suggestion engine in Expense Coding matches on amount and a date window,
-- which is inherently ambiguous: on 2026-10-17..10-30 Donnovan Williams Sr has a
-- $27.93 deduction and TWO $27.93 Lyft charges (10/21 and 10/26). Once an
-- accountant has decided which charge a deduction belongs to, that decision has
-- to be durable, or the same deduction is offered again against the next
-- identically-priced charge and gets paid back twice. The column is the memory;
-- the partial unique index is what makes it a guarantee rather than a habit.
--
-- WRITTEN-OFF DEDUCTIONS
-- Three July deductions were written off by owner decision on 2026-08-05 and
-- were never collected (Donnovan Williams Sr -$14.97, Shanice Downer -$26.96,
-- Torika Cowa -$11.95). They stay coded to Transportation (240) and are never
-- linked or suggested. Note their descriptions do NOT begin "Lyft/Uber ride" --
-- they use the older free-text wording ("Lyft 7/12 (paid by SSC) | WRITTEN OFF
-- ...") -- so the exclusion below keys on the WRITTEN OFF marker, not on the
-- description prefix. A prefix-only filter would exclude them by accident
-- today and stop excluding them the moment somebody re-words a row.
-- ============================================================================

alter table public.staff_payroll_adjustment
  add column if not exists ride_bank_transaction_id uuid
    references public.bank_transaction (id) on delete set null;

comment on column public.staff_payroll_adjustment.ride_bank_transaction_id is
  'The Lyft/Uber bank_transaction this ride deduction repays. NULL for every '
  'adjustment that is not a ride advance, and for a ride deduction whose charge '
  'has not been identified yet. Set only by an accountant confirming a '
  'suggestion in Expense Coding (or by the reviewed backfill in migration '
  '20261123193813). One charge can be linked to at most one deduction.';

-- One charge repays at most one deduction, and therefore one deduction can
-- never be suggested against a second charge. Partial, so the thousands of
-- adjustments that are not ride advances all keep NULL without colliding.
create unique index if not exists staff_payroll_adjustment_ride_charge_uniq
  on public.staff_payroll_adjustment (ride_bank_transaction_id)
  where ride_bank_transaction_id is not null;

-- Reverse lookup: "does this charge already have a deduction?" is asked for
-- every Lyft/Uber row the coding queue renders.
create index if not exists staff_payroll_adjustment_ride_charge_idx
  on public.staff_payroll_adjustment (ride_bank_transaction_id)
  where ride_bank_transaction_id is not null;

-- ============================================================================
-- Backfill: the 15 matches reviewed on 2026-11-23
-- ============================================================================
-- Derived from the rule, not from a pasted list of ids, so that what lands in
-- production is the same rule the application applies -- and then CHECKED
-- against the hand-reviewed totals. If the data no longer produces exactly
-- those 15 rows and $377.12, this migration FAILS rather than writing a
-- different set of links than the one a person actually looked at.
--
-- The rule (both directions must be unique -- an ambiguous pair is left for an
-- accountant to resolve in the UI, never guessed here):
--   * deduction: adjustment_type 'deduction', description mentions Lyft or
--     Uber, applied = true, NOT written off, not already linked
--   * charge:    direction 'debit', description mentions Lyft or Uber, and is
--     NOT a "WF Direct Pay-Payment-" payout memo. Those payout memos mention
--     Lyft because the net payout had a ride deducted from it ("Lyft adv",
--     "Lyft Dedct", "lyft deductn", "Lyft rides"); there are SEVEN of them and
--     they are payouts of $439-$1,108, not ride charges.
--   * amount:    abs(deduction.amount) = charge.amount exactly
--   * window:    charge date in [period_start - 21 days, period_end + 10 days]
--   * uniqueness: exactly one candidate charge for the deduction AND exactly
--     one candidate deduction for the charge
--
-- Scope limit: only matches whose charge is ALREADY CODED are backfilled. A
-- 16th match exists by the same rule -- the $12.72 charge of 2026-10-27 against
-- Donnovan Williams Sr's 10/17-10/30 deduction -- and it is deliberately left
-- UNLINKED, because that charge is still in the coding queue and its link
-- belongs to the accountant who codes it, through the UI, with the worker and
-- category 150 written at the same time.
do $$
declare
  v_rows   integer;
  v_total  numeric;
begin
  with ded as (
    select a.id, abs(a.amount) as amt, a.period_start, a.period_end
      from public.staff_payroll_adjustment a
     where a.adjustment_type = 'deduction'
       and a.description ~* '(lyft|uber)'
       and a.description !~* 'written off'
       and a.applied = true
       and a.ride_bank_transaction_id is null
  ),
  chg as (
    select t.id, t.transaction_date, t.amount
      from public.bank_transaction t
     where t.direction = 'debit'
       and t.description ~* '(lyft|uber)'
       and t.description !~* 'direct pay'
       and t.status = 'coded'
  ),
  cand as (
    select d.id as ded_id, c.id as chg_id, d.amt
      from ded d
      join chg c
        on c.amount = d.amt
       and c.transaction_date
             between d.period_start - interval '21 day'
                 and d.period_end   + interval '10 day'
  ),
  uniq as (
    select k.*
      from cand k
     where (select count(*) from cand x where x.ded_id = k.ded_id) = 1
       and (select count(*) from cand y where y.chg_id = k.chg_id) = 1
  ),
  upd as (
    update public.staff_payroll_adjustment a
       set ride_bank_transaction_id = u.chg_id
      from uniq u
     where a.id = u.ded_id
    returning abs(a.amount) as amt
  )
  select count(*), coalesce(sum(amt), 0) into v_rows, v_total from upd;

  if v_rows <> 15 or v_total <> 377.12 then
    raise exception
      'ride advance backfill: expected 15 links totalling $377.12, derived % links totalling $%. '
      'The reviewed match set has changed -- re-review before linking anything.',
      v_rows, v_total;
  end if;

  raise notice 'ride advance backfill: % links, $% total', v_rows, v_total;
end
$$;
