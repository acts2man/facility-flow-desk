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
