// ============================================================================
// Lyft/Uber ride advances — the only module that reads or writes the link
// ============================================================================
// Split out from rideAdvanceMatch.js so the rules can be imported and tested
// without pulling in the Supabase client (the same split weeklyInsuranceCheck /
// weeklyInsuranceCheckApi and billingProfileOperational / ...Api already use).
//
// WHAT IT WRITES: one column, staff_payroll_adjustment.ride_bank_transaction_id,
// and nothing else. No payment, no payout, no check register row, no
// intercompany transfer. The deduction's own amount, period, worker and
// description are never touched — this records which charge a deduction repays,
// it does not restate the deduction.
//
// WHO MAY WRITE IT: whoever can already code an expense. staff_payroll_adjustment
// has RLS OFF (no policies at all, read 2026-11-23), which is the documented
// open-RLS shape of this schema rather than something this feature chose; the
// gate that matters in practice is that the only call site is inside the
// Expense Coding modal. Tightening that table is an owner-level decision
// recorded in docs/agent/SECURITY_REVIEW_BACKLOG.md and is NOT changed here.
//
// WHY THE DATABASE STILL HAS THE LAST WORD: the partial unique index
// staff_payroll_adjustment_ride_charge_uniq means a second attempt to link the
// same charge fails at the database, not merely in the UI. linkRideAdvance()
// turns that failure into a sentence an accountant can act on instead of a
// Postgres error code.
// ============================================================================

import { base44 } from "@/api/base44Client";
import { filterAll } from "@/lib/paginatedFetch";
import { isRideDeduction, isRideChargeTransaction } from "@/lib/rideAdvanceMatch";

/**
 * Every ride deduction on file.
 *
 * Reads all `deduction` rows and filters in the browser, because
 * staff_payroll_adjustment holds 34 deductions in total (read 2026-11-23) and
 * the Supabase adapter has no `ilike` operator — so a description match cannot
 * be pushed to the server without adding one. If that table ever grows by
 * orders of magnitude this wants a server-side predicate; at 34 rows a filter
 * here is cheaper than the round trips an amount-keyed query would cost.
 */
export async function fetchRideDeductions() {
  const rows = await filterAll("StaffPayrollAdjustment", { adjustment_type: "deduction" }, "-created_at");
  return (rows || []).filter(isRideDeduction);
}

/**
 * The ride-charge pool needed to judge a suggestion, scoped to the amounts that
 * could possibly pair with something.
 *
 * This pool is what makes the reverse-direction uniqueness check possible: a
 * candidate deduction is only pre-filled when no OTHER ride charge would pair
 * with it too. Scoped by `$in` on the handful of distinct ride-deduction
 * amounts rather than fetching every Lyft/Uber debit (389 of them, and growing
 * every week) — and through filterAll, so a future amount shared by hundreds of
 * debits still pages past the 1,000-row cap.
 */
export async function fetchRideChargePool(deductions) {
  const amounts = [...new Set((deductions || []).map((d) => Math.abs(Number(d.amount) || 0)))].filter(
    (a) => a > 0
  );
  if (amounts.length === 0) return [];
  const rows = await filterAll(
    "BankTransaction",
    { direction: "debit", amount: { $in: amounts } },
    "-transaction_date"
  );
  return (rows || []).filter(isRideChargeTransaction);
}

/**
 * Record that `deductionId` repays `chargeId`.
 *
 * Called ONLY after the transaction itself has been coded successfully, for the
 * same reason the PNI link is applied in that order: the link is a record of a
 * decision, never a condition of the coding succeeding, so a failure here must
 * not be mistakable for a coding failure. Returns a verdict rather than
 * throwing so the caller can surface it as a warning beside a save that worked.
 *
 * @returns {{ok: true} | {ok: false, error: string, alreadyLinked?: boolean}}
 */
export async function linkRideAdvance(deductionId, chargeId) {
  if (!deductionId || !chargeId) return { ok: false, error: "Missing the deduction or the charge." };
  try {
    await base44.entities.StaffPayrollAdjustment.update(deductionId, {
      ride_bank_transaction_id: chargeId,
    });
    return { ok: true };
  } catch (err) {
    const message = String(err?.message || err || "");
    // The partial unique index refused it: somebody linked this charge first.
    if (/staff_payroll_adjustment_ride_charge_uniq|duplicate key|23505/i.test(message)) {
      return {
        ok: false,
        alreadyLinked: true,
        error:
          "This charge was already linked to a ride deduction by someone else. " +
          "The coding was saved; reopen the row to see which deduction holds it.",
      };
    }
    // The column is missing until migration 20261123193813 is applied. The
    // frontend and the migration deploy on the same merge but not necessarily
    // in that order (CLAUDE.md section 11), so say so plainly rather than
    // showing a schema error to an accountant.
    if (/ride_bank_transaction_id/i.test(message) && /column|schema|does not exist/i.test(message)) {
      return {
        ok: false,
        error:
          "The coding was saved, but the ride-advance link could not be recorded yet — " +
          "this database has not taken the ride-advance migration. No action needed; " +
          "re-link it once the migration lands.",
      };
    }
    return { ok: false, error: message || "Could not record the ride-advance link." };
  }
}

/**
 * What each of these charges is currently coded to: chargeId -> numeric
 * expense_category code, or null when it has no allocation yet (still in the
 * coding queue). Used by the reverse-direction panel to tell "not coded at all"
 * from "coded to Transportation, wants re-coding to 150" from "already an
 * advance, nothing to do".
 *
 * Reads allocations and categories only — no write, and nothing resident- or
 * rate-bearing.
 */
export async function fetchRideChargeCodings(chargeIds) {
  const ids = [...new Set((chargeIds || []).filter(Boolean))];
  if (ids.length === 0) return {};
  const [allocations, categories] = await Promise.all([
    filterAll("TransactionAllocation", { bank_transaction_id: { $in: ids } }),
    filterAll("ExpenseCategory", { active: true }),
  ]);
  const codeById = Object.fromEntries((categories || []).map((c) => [c.id, Number(c.code)]));
  const out = {};
  for (const alloc of allocations || []) {
    const code = codeById[alloc.expense_category_id];
    // A split charge could in principle carry two categories. Report the first
    // seen rather than inventing a winner; the panel only uses it to describe
    // the current state, and the accountant sees the real coding in the queue.
    if (out[alloc.bank_transaction_id] === undefined) {
      out[alloc.bank_transaction_id] = code === undefined ? null : code;
    }
  }
  for (const id of ids) if (out[id] === undefined) out[id] = null;
  return out;
}

/**
 * Ride charges that could pair with ONE deduction, with their current coding.
 * The reverse direction of the Expense Coding suggestion: a deduction has just
 * been entered or applied, and the charge may already be on file.
 */
export async function fetchRideChargesForDeduction(deduction) {
  const pool = await fetchRideChargePool([deduction]);
  const codings = await fetchRideChargeCodings(pool.map((c) => c.id));
  return { pool, codings };
}
