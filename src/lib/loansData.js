// Data layer for the Loans screens — the Payroll list and the Loans card on a
// staff file.
//
// Every WRITE goes through a staff_loan_* RPC. Nothing here writes staff_loan,
// staff_loan_installment or staff_loan_payment directly, for the same reason
// payoutRunsData.js does not write disbursement_entry: changing a loan is one
// transaction that moves a balance AND records who decided it, and a direct
// table write from the client is exactly the hand-edit this screen exists to
// replace. (The previous Add-loan dialog did insert straight into staff_loan;
// that path is gone.)
//
// Every read resolves the lending company BY NAME server-side. No screen in
// this feature renders a bare LLC-00NN.

import { supabase } from '@/lib/supabaseClient';

/** How an advance went out, and how an outside repayment came back. */
export const LOAN_METHODS = [
  { value: 'check', label: 'Check', referenceLabel: 'Check #' },
  { value: 'ach', label: 'ACH / Direct deposit', referenceLabel: 'Reference / trace #' },
  { value: 'zelle', label: 'Zelle', referenceLabel: 'Reference' },
  { value: 'cash', label: 'Cash', referenceLabel: 'Reference' },
  { value: 'other', label: 'Other', referenceLabel: 'Reference' },
];

export function loanMethodConfig(value) {
  return LOAN_METHODS.find((m) => m.value === value)
    || { value, label: value || '—', referenceLabel: 'Reference' };
}

export function loanMethodLabel(value) {
  return value ? loanMethodConfig(value).label : '—';
}

/** One worker's loans, with the reconciliation the screen shows. */
export async function getStaffLoansDetail(staffId) {
  if (!staffId) return [];
  const { data, error } = await supabase.rpc('get_staff_loans_detail', { p_staff_id: staffId });
  if (error) throw error;
  return data || [];
}

/** Every loan across every company, for the Payroll list. */
export async function getLoansOverview({ llcId = null, status = null } = {}) {
  const { data, error } = await supabase.rpc('get_loans_overview', {
    p_llc_id: llcId || null,
    p_status: status || null,
  });
  if (error) throw error;
  return data || [];
}

/** The repayment schedule: the advance, what was taken, what is still to come. */
export async function getLoanSchedule(loanId) {
  if (!loanId) return [];
  const { data, error } = await supabase.rpc('get_loan_schedule', { p_loan_id: loanId });
  if (error) throw error;
  return data || [];
}

/** Who did what to this loan, and when. */
export async function getLoanEvents(loanId) {
  if (!loanId) return [];
  const { data, error } = await supabase.rpc('get_loan_events', { p_loan_id: loanId });
  if (error) throw error;
  return data || [];
}

// ── Writes ─────────────────────────────────────────────────────────────────
// Each RPC returns { ok: false, error } for a validation failure — a rendered
// message, NOT a thrown error — so a dialog can put it next to the field that
// caused it. A thrown error means the call itself failed (no access, no
// network) and is surfaced as one.

/**
 * Create a loan. The lending company is required by the RPC, not just the form:
 * it is whose money went out, and it decides which company's payout the
 * repayment comes off and which 1099 it lands on.
 *
 * Dates are passed as the 'YYYY-MM-DD' strings the pickers already produce and
 * are never round-tripped through a JS Date, which would reinterpret them in
 * UTC and shift the day (CLAUDE.md §3.10).
 */
export async function createStaffLoan({
  staffId, llcId, principal, installmentAmount, totalInstallments,
  advancedOn = null, advanceMethod = null, advanceReference = null,
  firstPeriodStart = null, firstPeriodEnd = null, description = null, notes = null,
}) {
  const { data, error } = await supabase.rpc('staff_loan_create', {
    p_staff_id: staffId,
    p_llc_id: llcId,
    p_principal: principal,
    p_installment_amount: installmentAmount,
    p_total_installments: totalInstallments,
    p_advanced_on: advancedOn || null,
    p_advance_method: advanceMethod || null,
    p_advance_reference: advanceReference || null,
    p_first_period_start: firstPeriodStart || null,
    p_first_period_end: firstPeriodEnd || null,
    p_description: description || null,
    p_notes: notes || null,
  });
  if (error) throw error;
  return data;
}

/** Stop future deductions. Changes no balance and no history. */
export async function pauseStaffLoan(loanId, reason) {
  const { data, error } = await supabase.rpc('staff_loan_pause', {
    p_loan_id: loanId, p_reason: reason,
  });
  if (error) throw error;
  return data;
}

/** Start them again. */
export async function resumeStaffLoan(loanId, note = null) {
  const { data, error } = await supabase.rpc('staff_loan_resume', {
    p_loan_id: loanId, p_note: note || null,
  });
  if (error) throw error;
  return data;
}

/**
 * Change what FUTURE periods take. The RPC touches one column and writes one
 * event; there is no code path in it that could alter a period already
 * deducted.
 */
export async function setStaffLoanInstallment(loanId, newAmount, reason = null) {
  const { data, error } = await supabase.rpc('staff_loan_set_installment', {
    p_loan_id: loanId, p_new_amount: newAmount, p_reason: reason || null,
  });
  if (error) throw error;
  return data;
}

/**
 * A repayment the worker handed over directly. It is NOT an installment — it
 * never came off a payout — so it reduces the balance without moving
 * installments_paid.
 */
export async function recordLoanCashPayment({
  loanId, amount, paidOn, method = 'cash', reference = null, note = null,
}) {
  const { data, error } = await supabase.rpc('staff_loan_record_cash_payment', {
    p_loan_id: loanId,
    p_amount: amount,
    p_paid_on: paidOn,
    p_method: method,
    p_reference: reference || null,
    p_note: note || null,
  });
  if (error) throw error;
  return data;
}

/** Forgive what is left. The reason is required by the RPC, not just the UI. */
export async function writeOffStaffLoan(loanId, reason) {
  const { data, error } = await supabase.rpc('staff_loan_write_off', {
    p_loan_id: loanId, p_reason: reason,
  });
  if (error) throw error;
  return data;
}

/** Active companies, by NAME, for the lending-company picker and the filter. */
export async function getLendingLlcs() {
  const { data, error } = await supabase
    .from('llc')
    .select('llc_id, name')
    .eq('status', 'active')
    .order('name');
  if (error) throw error;
  return data || [];
}

/**
 * Pay periods for the "first period to deduct from" picker, from the current
 * one forward. period_start/period_end are the pair the RPC validates against
 * the calendar, and pay_date is what the office actually says out loud.
 */
export async function getUpcomingPayPeriods(fromISO, limit = 27) {
  const { data, error } = await supabase
    .from('pay_period')
    .select('period_start, period_end, pay_date')
    .gte('period_end', fromISO)
    .order('period_start')
    .limit(limit);
  if (error) throw error;
  return data || [];
}

/** Active workers, for the worker picker when the form was not opened from one. */
export async function getLoanEligibleStaff() {
  const { data, error } = await supabase
    .from('staff')
    .select('id, first_name, last_name')
    .eq('status', 'active');
  if (error) throw error;
  // The dropdown shows "First Last", so sort on that exact text. The old
  // order('last_name') looked alphabetical only if you read surnames.
  return (data || [])
    .map((s) => ({
      ...s,
      name: `${s.first_name || ''} ${s.last_name || ''}`.trim(),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}
