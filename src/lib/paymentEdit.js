// Pure rules for the "Edit payment" dialog on Payments -> History.
//
// The database (edit_contractor_payment) is the authority and refuses
// everything below again. These rules exist so the dialog can say so BEFORE a
// round trip, and so a test can pin them.
//
// What an edit can change: method, check/reference number, pay date, bank
// account. Never the amount, worker, company or pay period (void + re-record).

import { methodConfig } from '@/lib/paymentsData';
import { invalidatePayoutQueries } from '@/lib/payoutQueries';

export const EDITABLE_METHODS = ['ach', 'check', 'zelle', 'cash', 'other'];

// Sources the database will not edit (bank-statement backfills). Mirrored in
// contractor_payment_edit_block(); the server has the last word.
const NON_EDITABLE_SOURCES = ['check_register_backfill', 'disbursement_backfill'];

/**
 * Should the History row show an Edit button at all? Hides the cases that can
 * never be edited. Rows that look editable here may still be refused by the
 * server (cleared check, no register row); the dialog shows that sentence.
 */
export function canOfferEdit(row) {
  if (!row) return false;
  if (row.status === 'voided') return false;
  if (row.payment_type === 'placement_commission') return false;
  if (NON_EDITABLE_SOURCES.includes(row.source)) return false;
  return true;
}

/** Label for the number box, by method. */
export function referenceLabelFor(method) {
  return methodConfig(method).referenceLabel;
}

/** Check and ACH need a number; the others may leave it blank. */
export function referenceRequiredFor(method) {
  return method === 'check' || method === 'ach';
}

/**
 * The reference to show when the method changes. Moving ACH <-> Check clears
 * it: an ACH trace number must never become a "check #". It is never filled in
 * for the operator (check numbers are typed, never suggested).
 */
export function referenceAfterMethodChange(oldMethod, newMethod, currentReference) {
  if (oldMethod === newMethod) return currentReference || '';
  if (newMethod === 'check' || oldMethod === 'check' || newMethod === 'ach' || oldMethod === 'ach') return '';
  return currentReference || '';
}

/** True when the form differs from what is on file (nothing else is "a change"). */
export function hasChanges(current, form) {
  if (!current || !form) return false;
  return (
    (current.method || '') !== (form.method || '') ||
    String(current.reference || '').trim() !== String(form.reference || '').trim() ||
    (current.pay_date || '') !== (form.payDate || '') ||
    ((form.bankAccountId || '') !== '' && (form.bankAccountId || '') !== (current.bank_account_id || ''))
  );
}

/**
 * First problem with the form, as a sentence, or null when it can be reviewed.
 * `current` is the edit context; `form` is { method, reference, payDate,
 * bankAccountId, reason }.
 */
export function validateEdit(current, form) {
  if (!form.method || !EDITABLE_METHODS.includes(form.method)) return 'Choose how it was paid.';
  if (referenceRequiredFor(form.method) && !String(form.reference || '').trim()) {
    return form.method === 'check' ? 'Enter the check number.' : 'Enter the reference / trace number.';
  }
  if (!form.payDate) return 'Enter the date it was paid.';
  if (!String(form.reason || '').trim()) return 'Say why you are changing it.';
  if (!hasChanges(current, form)) return 'Nothing to change.';
  return null;
}

/** "ACH WF-111626-S" / "Check 1410" — how a before/after line reads. */
export function describePayment({ method, reference } = {}) {
  const m = methodConfig(method).label.split(' ')[0];
  const ref = String(reference || '').trim();
  return ref ? `${m} ${ref}` : m;
}

/** After a save: refresh every payout list, and the Check Register (it shows the new number). */
export function invalidateAfterPaymentEdit(qc) {
  invalidatePayoutQueries(qc);
  return qc.invalidateQueries({ queryKey: ['check-register-all'] });
}

// ── Correct amount (add approved days / adjustments to a recorded payment) ──
//
// The database (correct_contractor_payment_amount) is the authority. These rules
// only decide what the dialog offers and says before a round trip.

const NON_CORRECTABLE_SOURCES = ['check_register_backfill', 'disbursement_backfill'];

/** Should the History row show "Correct amount"? Hides the cases that can never be corrected. */
export function canOfferCorrect(row) {
  if (!row) return false;
  if (row.status === 'voided' || row.status === 'cleared') return false;
  if (row.payment_type && row.payment_type !== 'contractor_payout') return false;
  if (NON_CORRECTABLE_SOURCES.includes(row.source)) return false;
  if (row.source && row.source !== 'payments_ui') return false;
  return true;
}

const money2 = (v) =>
  `$${(Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Sum of the picked days and adjustments, in dollars (for the "adds" line). */
export function pickedTotal(ctx, timecardIds, adjustmentIds) {
  const tcSet = new Set(timecardIds || []);
  const adjSet = new Set(adjustmentIds || []);
  const days = (ctx?.timecards || []).filter((t) => tcSet.has(t.id));
  const adjs = (ctx?.adjustments || []).filter((a) => adjSet.has(a.id));
  const dayGross = days.reduce((n, t) => n + (Number(t.amount) || 0), 0);
  const adjNet = adjs.reduce((n, a) => n + (Number(a.signed_amount) || 0), 0);
  return { days: days.length, dayGross, adjNet, total: dayGross + adjNet };
}

/** First problem with the correction form as a sentence, or null when it can be reviewed. */
export function validateCorrection(ctx, form) {
  const picked = (form.timecardIds?.length || 0) + (form.adjustmentIds?.length || 0);
  if (picked === 0) return 'Tick at least one approved day or adjustment to add.';
  if (pickedTotal(ctx, form.timecardIds, form.adjustmentIds).total <= 0) {
    return 'That would not raise the payment. To lower a payment, void it and record it again.';
  }
  if (!String(form.reason || '').trim()) return 'Say why you are correcting it.';
  return null;
}

/** "Shanice Downer: 11 days $2,090.00 -> 12 days $2,280.00" for the review box. */
export function describeCorrection(res) {
  if (!res?.before || !res?.after) return '';
  const d = (n) => String(Number(n));
  return `${res.worker || 'Worker'}: ${d(res.before.days)} days ${money2(res.before.net_amount)} -> ${d(res.after.days)} days ${money2(res.after.net_amount)}`;
}
