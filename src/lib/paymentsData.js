// Data layer for the Payments screen, the Loans card and RecordPaymentDialog.
//
// Every WRITE goes through record_contractor_payment / void_contractor_payment.
// Nothing here writes contractor_payment, check_register, timecard,
// staff_payroll_adjustment or staff_loan_installment directly, for the same
// reason payoutRunsData.js does not: recording a payment is ONE transaction
// that writes the ledger row AND settles the timecards AND applies the
// adjustments AND takes the loan installment. A direct table write from the
// client is the hand-edit this feature exists to replace.
//
// Loans are no longer written from here at all — see the note where
// addStaffLoan used to be, and src/lib/loansData.js for what replaced it.

import { supabase } from '@/lib/supabaseClient';

/** Payment methods, in the ledger's own vocabulary (contractor_payment.method). */
export const PAYMENT_METHODS = [
  { value: 'ach',   label: 'ACH / Direct deposit', referenceLabel: 'Reference / trace #', referenceRequired: true },
  { value: 'check', label: 'Check',               referenceLabel: 'Check #',              referenceRequired: true },
  { value: 'zelle', label: 'Zelle',               referenceLabel: 'Reference',            referenceRequired: false },
  { value: 'cash',  label: 'Cash',                referenceLabel: 'Reference',            referenceRequired: false },
  { value: 'other', label: 'Other',               referenceLabel: 'Reference',            referenceRequired: false },
];

export const PAYMENT_TYPES = [
  { value: 'contractor_payout', label: 'Contractor payout' },
  { value: 'rate_correction',   label: 'Rate correction' },
  { value: 'bonus',             label: 'Bonus' },
  { value: 'extra_days',        label: 'Extra days' },
  { value: 'transportation',    label: 'Transportation' },
  { value: 'placement_commission', label: 'Placement commission' },
  { value: 'loan_advance',      label: 'Advance (not 1099 income)' },
  { value: 'loan_repayment',    label: 'Advance repayment' },
  { value: 'reimbursement',     label: 'Reimbursement' },
  { value: 'other',             label: 'Other' },
];

export function methodConfig(value) {
  return PAYMENT_METHODS.find((m) => m.value === value)
    || { value, label: value || '—', referenceLabel: 'Reference', referenceRequired: false };
}

export function methodLabel(value) {
  return methodConfig(value).label;
}

export function paymentTypeLabel(value) {
  return PAYMENT_TYPES.find((t) => t.value === value)?.label || value || '—';
}

/**
 * Everything still owed, ALL-TIME — not scoped to the period on screen. Every
 * (worker, paying LLC, pay period) back to 2026-06-27 with approved unpaid
 * timecards or unapplied adjustments.
 */
export async function getOutstandingPayouts({ llcId = null, staffId = null } = {}) {
  const { data, error } = await supabase.rpc('get_outstanding_payouts', {
    p_llc_id: llcId,
    p_staff_id: staffId,
  });
  if (error) throw error;
  return data || [];
}

/**
 * Record one payment. ALWAYS called twice by the dialog: once with dryRun true
 * to show the operator what will happen, then once with dryRun false on
 * confirm. The RPC itself defaults to a dry run, so a call that forgets the
 * flag writes nothing.
 *
 * Returns the RPC's jsonb verbatim. A validation failure comes back as
 * { ok: false, error } — a rendered message, NOT a thrown error, so the dialog
 * can put it next to the field that caused it.
 */
export async function recordContractorPayment({
  staffId, llcId, periodStart, periodEnd, payDate, method, reference,
  bankAccountId, gross, adjustmentIds = [], loanId = null, loanAmount = 0,
  paymentType = 'contractor_payout', notes = null, enteredBy = null,
  markTimecardsPaid = true, dryRun = true,
}) {
  const { data, error } = await supabase.rpc('record_contractor_payment', {
    p_staff_id: staffId,
    p_llc_id: llcId,
    // Pay-period and pay dates are DATE columns and are carried as the
    // 'YYYY-MM-DD' strings they already are. Never round-tripped through a JS
    // Date, which would reinterpret them in UTC and shift the day (CLAUDE.md §3.10).
    p_period_start: periodStart || null,
    p_period_end: periodEnd || null,
    p_pay_date: payDate,
    p_method: method,
    p_reference: reference || null,
    p_bank_account_id: bankAccountId || null,
    p_gross: gross,
    p_adjustment_ids: adjustmentIds,
    p_loan_id: loanId,
    p_loan_amount: loanAmount || 0,
    p_payment_type: paymentType,
    p_notes: notes || null,
    p_entered_by: enteredBy || null,
    p_mark_timecards_paid: markTimecardsPaid,
    p_dry_run: dryRun,
  });
  if (error) throw error;
  return data;
}

/**
 * Unwind one recorded payment. The reason is required by the RPC, not just the
 * UI. Like recordContractorPayment this is called TWICE — dryRun true to show
 * what will be reversed, then dryRun false on confirm — and the RPC itself
 * defaults to a dry run, so a call that forgets the flag reverses nothing.
 */
export async function voidContractorPayment(paymentId, reason, { dryRun = true } = {}) {
  const { data, error } = await supabase.rpc('void_contractor_payment', {
    p_payment_id: paymentId,
    p_reason: reason,
    p_dry_run: dryRun,
  });
  if (error) throw error;
  return data;
}

/**
 * Can this recorded payment be edited, and what does it look like right now?
 * Returns { ok, editable, blocked_reason, llc_id, method, reference, pay_date,
 * bank_account_id, net_amount, check_register_id }. A payment that cannot be
 * edited comes back with editable false and the sentence to show.
 */
export async function getContractorPaymentEditContext(paymentId) {
  const { data, error } = await supabase.rpc('get_contractor_payment_edit_context', {
    p_payment_id: paymentId,
  });
  if (error) throw error;
  return data;
}

/**
 * Change HOW an already-recorded payment was paid (e.g. ACH -> Check): method,
 * check/reference number, pay date and bank account. It never takes an amount,
 * a worker or a pay period; those need a void and a new payment.
 *
 * Called TWICE by the dialog: dryRun true to show before/after, then false on
 * confirm. The RPC defaults to a dry run, so a call that forgets the flag
 * writes nothing. A refusal comes back as { ok: false, error }, not a throw.
 * Dates are the 'YYYY-MM-DD' strings they already are (CLAUDE.md §3.10).
 */
export async function editContractorPayment(
  paymentId,
  { method, reference, payDate, bankAccountId, reason },
  { dryRun = true } = {},
) {
  const { data, error } = await supabase.rpc('edit_contractor_payment', {
    p_payment_id: paymentId,
    p_method: method,
    p_reference: reference || null,
    p_pay_date: payDate || null,
    p_bank_account_id: bankAccountId || null,
    p_reason: reason,
    p_dry_run: dryRun,
  });
  if (error) throw error;
  return data;
}

/**
 * What the "Correct amount" dialog needs: whether this payment may be corrected
 * and, if so, the approved unpaid days and unapplied adjustments that could be
 * added to it. Read-only.
 */
export async function getContractorPaymentCorrectionContext(paymentId) {
  const { data, error } = await supabase.rpc('get_contractor_payment_correction_context', {
    p_payment_id: paymentId,
  });
  if (error) throw error;
  return data;
}

/**
 * Add approved, unpaid days and/or unapplied adjustments to ONE recorded
 * payment (it stays one payment). There is NO amount argument: the database
 * works the new amount out from the days and the pay rate, and never lowers it.
 *
 * Called TWICE by the dialog: dryRun true to show before/after, then false on
 * confirm. The RPC defaults to a dry run too.
 */
export async function correctContractorPaymentAmount(
  paymentId,
  { timecardIds = [], adjustmentIds = [], reason },
  { dryRun = true } = {},
) {
  const { data, error } = await supabase.rpc('correct_contractor_payment_amount', {
    p_payment_id: paymentId,
    p_timecard_ids: timecardIds,
    p_adjustment_ids: adjustmentIds,
    p_reason: reason,
    p_dry_run: dryRun,
  });
  if (error) throw error;
  return data;
}

/**
 * The payout day for a pay period, for the Record Payment pay-date default.
 * { found, pay_date, scheduled_pay_date, moved_back, why }. found = false when
 * no pay period matches (the dialog then keeps today's date).
 */
export async function getPayoutDefaultPayDate(periodStart, periodEnd) {
  const { data, error } = await supabase.rpc('payout_default_pay_date', {
    p_period_start: periodStart,
    p_period_end: periodEnd,
  });
  if (error) throw error;
  return data;
}

/**
 * The payment history table on the Payments screen.
 *
 * Goes through get_contractor_payments rather than reading the table, because
 * contractor_payment is FINANCE-ONLY at the RLS layer while this screen is
 * gated on the payroll tier. A direct select would hand an office_manager an
 * empty table — not an error — which reads as "nothing has been paid". The
 * function is SECURITY DEFINER, checks the caller's tier itself, and resolves
 * the worker, company and home names server-side.
 */
export async function getPaymentHistory({ limit = 500 } = {}) {
  const { data, error } = await supabase.rpc('get_contractor_payments', { p_limit: limit });
  if (error) throw error;
  return (data || []).map((r) => ({
    ...r,
    worker: r.worker || '—',
    llcName: r.llc_name || r.llc_id,
  }));
}

/** Active companies, by NAME. The screen never renders a bare LLC-00NN. */
export async function getLlcs() {
  const { data, error } = await supabase
    .from('llc')
    // dba_name too: "Diana Garcia (Sole Proprietor), dba Golden Legacy Senior
    // Care" is how the paying-company override is explained on screen.
    .select('llc_id, name, dba_name')
    .eq('status', 'active')
    .order('name');
  if (error) throw error;
  return data || [];
}

/** Bank accounts for one company. Empty when the company has none on file. */
export async function getBankAccounts(llcId) {
  if (!llcId) return [];
  const { data, error } = await supabase
    .from('bank_account')
    .select('id, account_name, bank_name, last_four')
    .eq('llc_id', llcId)
    .eq('active', true)
    .order('account_name');
  if (error) throw error;
  return data || [];
}

/**
 * This worker's UNAPPLIED adjustments at one company. Applied rows are excluded
 * here as well as refused by the RPC — an adjustment that has already been paid
 * should not be offerable in the first place.
 */
export async function getUnappliedAdjustments(staffId, llcId) {
  if (!staffId) return [];
  let q = supabase
    .from('staff_payroll_adjustment')
    // service_date says WHICH DAY the adjustment is for. Without it the picker
    // shows two identical "Lyft/Uber ride" lines and the operator has to guess
    // which one this payment settles.
    .select('id, period_start, period_end, adjustment_type, amount, description, llc_id, service_date')
    .eq('staff_id', staffId)
    .eq('applied', false)
    .order('period_start', { ascending: false });
  if (llcId) q = q.eq('llc_id', llcId);
  const { data, error } = await q;
  if (error) throw error;
  return data || [];
}

/** This worker's loans, newest first, with their installment history. */
export async function getStaffLoans(staffId) {
  if (!staffId) return [];
  const { data, error } = await supabase
    .from('staff_loan')
    .select('id, description, original_principal, installment_amount, total_installments, '
      + 'installments_paid, balance_remaining, status, llc_id, notes, created_at, '
      + 'installments:staff_loan_installment (id, period_start, period_end, amount, taken_on, notes)')
    .eq('staff_id', staffId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data || []).map((l) => ({
    ...l,
    installments: [...(l.installments || [])].sort(
      (a, b) => String(b.taken_on).localeCompare(String(a.taken_on)),
    ),
  }));
}

// addStaffLoan() USED TO LIVE HERE, and inserted straight into staff_loan from
// the browser. It is gone: creating a loan now goes through staff_loan_create
// (src/lib/loansData.js), which requires the lending company, validates the
// plan and records who created it. A direct table insert could do none of those
// things — and it is the reason the four live loans have no creator on record.

/**
 * Payments already recorded for one (worker, company, period) — the duplicate
 * check the dialog WARNS on. It is deliberately not a block: a single period
 * legitimately goes out as two checks (John Conteh's 08/08–08/21 Vita Bella
 * payout did), and the database has no unique constraint here for that reason.
 */
export async function getPaymentsForPeriod({ staffId, llcId, periodStart, periodEnd }) {
  if (!staffId || !llcId || !periodStart || !periodEnd) return [];
  // Same reader as the History tab, and for the same reason: a direct select
  // against finance-only RLS returns no rows for a payroll-tier caller, so the
  // warning would silently vanish for exactly the people it is meant to stop.
  const { data, error } = await supabase.rpc('get_contractor_payments', {
    p_staff_id: staffId,
    p_llc_id: llcId,
    p_period_start: periodStart,
    p_period_end: periodEnd,
    p_include_voided: false,
  });
  if (error) throw error;
  return data || [];
}

/**
 * Active workers, for the dialog's Worker picker when it was NOT opened from a
 * row. Ordered by name so the list reads the way an operator scans it.
 */
export async function getActiveStaff() {
  const { data, error } = await supabase
    .from('staff')
    .select('id, first_name, last_name, payment_method, payout_llc_override')
    .eq('status', 'active')
    .order('last_name');
  if (error) throw error;
  return (data || []).map((s) => ({
    ...s,
    name: `${s.first_name || ''} ${s.last_name || ''}`.trim(),
  }));
}

/**
 * How ONE worker is normally paid — staff.payment_method, in the scheduling
 * vocabulary ('live_check', 'direct_deposit').
 *
 * Read on its own because the dialog is opened from a staff profile with a
 * worker and nothing else, and defaulting the method to ACH there is how a live
 * check gets recorded as a direct deposit that never happened. Callers
 * translate to the ledger's vocabulary with ledgerMethodForStaff().
 */
export async function getStaffPaymentMethod(staffId) {
  if (!staffId) return null;
  const { data, error } = await supabase
    .from('staff')
    .select('payment_method')
    .eq('id', staffId)
    .maybeSingle();
  if (error) throw error;
  return data?.payment_method || null;
}

/**
 * The facts about ONE worker the payment dialog has to say out loud:
 * payment_method (the per-worker default), payout_llc_override (Defect 4 — read
 * from staff directly, never inferred from payout_paying_llc's answer, which
 * returns the company without saying an override produced it) and aka_names
 * (so a bank payee spelled the way the worker is also known is not flagged as
 * somebody else).
 */
export async function getStaffPayoutFacts(staffId) {
  if (!staffId) return null;
  const { data, error } = await supabase
    .from('staff')
    .select('id, first_name, last_name, payment_method, payout_llc_override, aka_names')
    .eq('id', staffId)
    .maybeSingle();
  if (error) throw error;
  return data ? { ...data, name: `${data.first_name || ''} ${data.last_name || ''}`.trim() } : null;
}

/**
 * Which workers carry a paying-company override, for the screens that list
 * many payouts at once (the preview, a payout run, the Outstanding tab). Only
 * rows WITH an override come back; everyone else has nothing to explain.
 */
export async function getStaffOverrides() {
  const { data, error } = await supabase
    .from('staff')
    .select('id, first_name, last_name, payout_llc_override')
    .not('payout_llc_override', 'is', null);
  if (error) throw error;
  return data || [];
}

/**
 * Which workers are deposited into ANOTHER PERSON'S account
 * (staff.payout_deposit_holder_staff_id), with the holder's name, the account's
 * last 4 and the note. Pass a staffId to read one worker; omit it for every
 * worker that carries one (the preview, a payout run, the Outstanding tab).
 *
 * Read on its own, NOT added to getStaffPayoutFacts / getStaffOverrides: the
 * frontend can go live before the migration that adds these columns does, and
 * a select naming a missing column fails the whole query. This one fails soft
 * — an error reads as "nobody has a holder" — so the screens that rely on the
 * other queries keep working either way. Returns rows shaped for
 * depositHolderMap().
 */
export async function getStaffDepositHolders(staffId = null) {
  let q = supabase
    .from('staff')
    .select('id, payout_deposit_holder_staff_id, payout_deposit_account_last4, payout_deposit_note')
    .not('payout_deposit_holder_staff_id', 'is', null);
  if (staffId) q = q.eq('id', staffId);
  const { data, error } = await q;
  if (error) {
    console.warn('[payments] deposit-holder read failed; treating as none', error.message || error);
    return [];
  }
  const rows = data || [];
  const holderIds = [...new Set(rows.map((r) => r.payout_deposit_holder_staff_id))];
  if (!holderIds.length) return [];
  const { data: holders, error: hErr } = await supabase
    .from('staff')
    .select('id, first_name, last_name')
    .in('id', holderIds);
  if (hErr) console.warn('[payments] deposit-holder name read failed', hErr.message || hErr);
  const nameOf = new Map((holders || []).map((h) => [h.id, `${h.first_name || ''} ${h.last_name || ''}`.trim()]));
  return rows.map((r) => ({ ...r, holder_name: nameOf.get(r.payout_deposit_holder_staff_id) || null }));
}

/**
 * The loan installments that fall due in a pay period, and which company each
 * comes off — get_period_loan_attachment, the SAME function payout_run_close
 * reads when it records installments. The dialog preselects from this rather
 * than from its own reading of staff_loan, so what it offers cannot drift from
 * what the close would take. Returns rows for every worker; callers filter.
 */
export async function getLoanAttachmentsForPeriod(periodStart, periodEnd) {
  if (!periodStart || !periodEnd) return [];
  const { data, error } = await supabase.rpc('get_period_loan_attachment', {
    p_start: periodStart,
    p_end: periodEnd,
  });
  if (error) throw error;
  return data || [];
}

/**
 * The bank payee for ONE worker at ONE company — staff_llc_ach_enrollment,
 * which is per worker per company. Null when there is no row, and the caller
 * says so rather than falling back to the worker's own name.
 */
export async function getAchEnrollment(staffId, llcId) {
  if (!staffId || !llcId) return null;
  const { data, error } = await supabase
    .from('staff_llc_ach_enrollment')
    .select('id, staff_id, llc_id, status, account_last4, bank_name, payee_name_at_bank, submitted_on, approved_on')
    .eq('staff_id', staffId)
    .eq('llc_id', llcId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

/**
 * Every payment already recorded for this worker and period, at ANY company —
 * the other half of Defect 3. Same reader as the History tab, for the same RLS
 * reason getPaymentsForPeriod gives. Voided rows are excluded.
 */
export async function getPaymentsForStaffPeriod({ staffId, periodStart, periodEnd }) {
  if (!staffId || !periodStart || !periodEnd) return [];
  const { data, error } = await supabase.rpc('get_contractor_payments', {
    p_staff_id: staffId,
    p_llc_id: null,
    p_period_start: periodStart,
    p_period_end: periodEnd,
    p_include_voided: false,
  });
  if (error) throw error;
  return data || [];
}

/**
 * The Unreconciled tab: paid days with no payment on record, grouped by worker
 * + paying company + pay period, biggest amount first.
 *
 * SECURITY DEFINER on the Postgres side for the same reason getPaymentHistory
 * is — the screen is payroll-tier, contractor_payment is finance-only at the
 * RLS layer — and it raises rather than returning an empty list to anyone
 * outside both tiers, because "nothing is unreconciled" is a dangerous thing to
 * say by accident.
 */
export async function getUnbackedPaid({ llcId = null, periodStart = null } = {}) {
  const { data, error } = await supabase.rpc('get_unbacked_paid_timecards', {
    p_llc_id: llcId,
    p_period_start: periodStart,
  });
  if (error) throw error;
  return data || [];
}

/**
 * Send unbacked paid days back to 'approved' so they show as owed again.
 *
 * Called TWICE like every other write on this screen — dryRun true to show what
 * changes, then dryRun false on confirm — and the RPC itself defaults to a dry
 * run, so a call that forgets the flag changes nothing. The reason is required
 * by the RPC, not just the UI: it is appended to each timecard's notes and is
 * the only record of why the days went back.
 *
 * It refuses any day that HAS a payment behind it. Undoing a real payment is a
 * void, and a void has to reverse the ledger row, the check register, the
 * adjustments and the loan installment too — voidContractorPayment does that.
 */
export async function revertUnbackedPaid(timecardIds, reason, { dryRun = true } = {}) {
  const { data, error } = await supabase.rpc('revert_unbacked_paid_timecards', {
    p_timecard_ids: timecardIds,
    p_reason: reason,
    p_dry_run: dryRun,
  });
  if (error) throw error;
  return data;
}

/**
 * Staff for the CSV importer's name matching, WITH their aliases. A bank
 * statement says whatever the person is called at the bank, and aka_names is
 * how the payout preview already tells "Donnovan Williams" from "Donovan
 * Williams" — the importer resolves names against the same column rather than
 * inventing a second notion of who somebody is.
 */
export async function getStaffForMatching() {
  const { data, error } = await supabase
    .from('staff')
    .select('id, first_name, last_name, aka_names, payment_method, payout_llc_override, status')
    .order('last_name');
  if (error) throw error;
  return (data || []).map((s) => ({
    ...s,
    name: `${s.first_name || ''} ${s.last_name || ''}`.trim(),
  }));
}

/**
 * check_register rows sharing a check number, for the payment dialog's
 * different-account duplicate warning (Rule 4). Scoped by number so this never
 * pulls the whole register — a check number typically has a handful of rows
 * across all accounts, never thousands.
 *
 * Pure filtering (same check # + amount + a DIFFERENT account) is
 * findDuplicateCheckDifferentAccount in src/lib/checkRegisterSearch.js; this
 * is only the fetch.
 */
export async function getCheckRegisterRowsByNumber(checkNumber) {
  const num = String(checkNumber ?? '').trim();
  if (!num) return [];
  const { data, error } = await supabase
    .from('check_register')
    .select('id, check_number, amount, bank_account_id, vendor_id, memo, status, check_date')
    .eq('check_number', num);
  if (error) throw error;
  return data || [];
}

/**
 * Companies for the importer, including dba_name — a statement is as likely to
 * carry the trading name as the registered one.
 */
export async function getLlcsForMatching() {
  const { data, error } = await supabase
    .from('llc')
    .select('llc_id, name, dba_name')
    .order('name');
  if (error) throw error;
  return data || [];
}
