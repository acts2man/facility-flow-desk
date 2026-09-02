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
 * Record a payment against one or more workers on a run. This is what sets
 * timecard.status = 'paid' AND timecard.disbursement_batch_id.
 */
export async function markPayoutRunPaid({
  batchId, entryIds, method, paidDate, reference, paymentStatus, note,
}) {
  const { data, error } = await supabase.rpc('payout_run_mark_paid', {
    p_batch_id: batchId,
    p_entry_ids: entryIds,
    p_method: method,
    p_paid_date: paidDate,
    p_reference: reference || null,
    p_payment_status: paymentStatus || 'sent',
    p_note: note || null,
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

/** PART 4 — one worker's payout entries, newest first. Read-only. */
export async function getStaffPayoutEntries(staffId) {
  const { data, error } = await supabase.rpc('get_staff_payout_entries', {
    p_staff_id: staffId,
  });
  if (error) throw error;
  return data || [];
}
