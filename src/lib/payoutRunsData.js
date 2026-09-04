// Data layer for the payout-run screen. Every write goes through a payout_run_*
// RPC — nothing here writes disbursement_batch, disbursement_entry, timecard,
// staff_payroll_adjustment or staff_loan_installment directly.
//
// That is deliberate. The whole point of this feature is that marking a worker
// paid is ONE operation that writes the payment AND settles the timecards
// together; a direct table write from the client is exactly the hand-edit that
// left 2,190 timecards saying 'paid' with no payment behind them.

import { supabase } from '@/lib/supabaseClient';

/**
 * Every LLC with payout activity in this period, with its run (when one has
 * been built) and the draft numbers from get_period_payout_preview.
 * LLC names come back resolved — the screen never renders a bare LLC-00NN.
 */
export async function getPayoutRuns(startISO, endISO) {
  const { data, error } = await supabase.rpc('get_payout_runs', {
    p_period_start: startISO,
    p_period_end: endISO,
  });
  if (error) throw error;
  return data || [];
}

/** One row per worker on a run: what they earned, and how they were paid. */
export async function getPayoutRunEntries(batchId) {
  const { data, error } = await supabase.rpc('get_payout_run_entries', {
    p_batch_id: batchId,
  });
  if (error) throw error;
  return data || [];
}

/** Build (or return) the draft run for one LLC and one pay period. */
export async function openPayoutRun({ periodStart, periodEnd, llcId }) {
  const { data, error } = await supabase.rpc('payout_run_open', {
    p_period_start: periodStart,
    p_period_end: periodEnd,
    p_llc_id: llcId,
  });
  if (error) throw error;
  return data;
}

/** Lock the amounts. draft → approved. */
export async function approvePayoutRun(batchId) {
  const { data, error } = await supabase.rpc('payout_run_approve', { p_batch_id: batchId });
  if (error) throw error;
  return data;
}

/**
 * Record a payment against one or more workers on a run.
 *
 * This one call writes, in a single transaction: the entry's payment fields,
 * the check_register row (every method, not just checks), the
 * contractor_payment 1099 ledger row, and timecard.status = 'paid' with
 * timecard.disbursement_batch_id. If any worker in the selection fails — an
 * already-paid entry, a duplicate check number, a missing paying LLC — the
 * whole call rolls back and nobody is half-paid.
 *
 * Returns per-worker `warnings` (notably "no vendor record") rather than
 * skipping a payment.
 */
export async function markPayoutRunPaid({
  batchId, entryIds, method, paidDate, reference, paymentStatus, note,
  bankAccountId, categoryId,
}) {
  const { data, error } = await supabase.rpc('payout_run_mark_paid', {
    p_batch_id: batchId,
    p_entry_ids: entryIds,
    p_method: method,
    p_paid_date: paidDate,
    p_reference: reference || null,
    p_payment_status: paymentStatus || 'sent',
    p_note: note || null,
    p_bank_account_id: bankAccountId || null,
    p_category_id: categoryId || null,
  });
  if (error) throw error;
  return data;
}

/**
 * Void one recorded payment. The database trigger carries the void across to
 * the check_register row and the contractor_payment ledger row, so a void
 * issued here and a void typed straight into /check-register behave identically.
 */
export async function voidPayoutRunPayment({ entryId, reason }) {
  const { data, error } = await supabase.rpc('void_disbursement_payment', {
    p_entry_id: entryId,
    p_reason: reason,
  });
  if (error) throw error;
  return data;
}

/**
 * Void a payment and write a NEW one in its place. The voided entry keeps its
 * history and the replacement points back at it through reissued_from_entry_id,
 * so the year-end summary still sees exactly one live payout for the period.
 */
export async function reissuePayoutRunPayment({
  entryId, reason, method, reference, paidDate, bankAccountId, categoryId, note,
}) {
  const { data, error } = await supabase.rpc('reissue_disbursement_payment', {
    p_entry_id: entryId,
    p_reason: reason,
    p_payment_method: method,
    p_payment_reference: reference || null,
    p_paid_date: paidDate || null,
    p_bank_account_id: bankAccountId || null,
    p_category_id: categoryId || null,
    p_memo_note: note || null,
  });
  if (error) throw error;
  return data;
}

/**
 * Settle the run: applies any still-unapplied adjustments, records the period's
 * loan installments against the LLC that was actually charged, and closes the
 * pay period once no run for it is still in flight.
 */
export async function closePayoutRun(batchId) {
  const { data, error } = await supabase.rpc('payout_run_close', { p_batch_id: batchId });
  if (error) throw error;
  return data;
}

/**
 * Throw away a DRAFT payout run — its entries and the batch row.
 *
 * DRY RUN BY DEFAULT, exactly as the RPC is: `payout_run_discard` refuses
 * anything that is not a draft, refuses a draft with any recorded payment on
 * it, and returns what it WOULD delete when p_dry_run is true. The dialog shows
 * that result and only then calls again with dryRun false.
 *
 * An approved, paid or closed run is NOT discarded here. Those unwind one
 * payment at a time through void_disbursement_payment / void_contractor_payment,
 * which already handle the ledger, the register and the timecards.
 *
 * The reason is required and is written to audit_log — the batch row is gone
 * afterwards, so the append-only trail is the only place a discard can still be
 * read from.
 */
export async function discardPayoutRun({ batchId, reason, dryRun = true }) {
  const { data, error } = await supabase.rpc('payout_run_discard', {
    p_batch_id: batchId,
    p_reason: reason,
    p_dry_run: dryRun,
  });
  if (error) throw error;
  return data;
}

/** PART 4 — one worker's payout entries, newest first. Read-only. */
export async function getStaffPayoutEntries(staffId) {
  const { data, error } = await supabase.rpc('get_staff_payout_entries', {
    p_staff_id: staffId,
  });
  if (error) throw error;
  return data || [];
}
