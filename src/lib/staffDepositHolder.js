// Deposit into another person's account — the edit half (StaffFormDialog).
//
// staff.payout_deposit_holder_staff_id / payout_deposit_account_last4 /
// payout_deposit_note. These change WHERE a worker's money is deposited, never
// who earned it: 1099 attribution is untouched. Never a full account number —
// the database CHECK allows exactly 4 digits or NULL, and so does this.
//
// The display half (the sentence on the payout screens) is in
// src/lib/paymentDecisions.js — depositHolderExplanation().

export const DEPOSIT_FIELDS = [
  'payout_deposit_holder_staff_id',
  'payout_deposit_account_last4',
  'payout_deposit_note',
];

/** A staff row (or nothing) → the editable form values, '' for unset. */
export function depositFormFrom(staff) {
  return {
    holderId: staff?.payout_deposit_holder_staff_id || '',
    last4: staff?.payout_deposit_account_last4 || '',
    note: staff?.payout_deposit_note || '',
  };
}

/**
 * What is wrong with the form, or null. Mirrors the database:
 *   • last 4 is exactly 4 digits, or empty;
 *   • the holder is not the worker themself;
 *   • a last 4 or a note with no holder chosen says nothing about whose account.
 */
export function depositFormError({ holderId, last4, note }, selfId = null) {
  const digits = String(last4 || '').trim();
  if (digits && !/^\d{4}$/.test(digits)) return 'Last 4 digits must be exactly 4 digits (0–9).';
  if (holderId && selfId && holderId === selfId) return 'A worker cannot be their own deposit account holder.';
  if (!holderId && (digits || String(note || '').trim())) return "Choose whose account the money goes into, or clear the last 4 and note.";
  return null;
}

/**
 * The staff columns to write: ONLY the ones that changed from what was loaded.
 * An unchanged form writes nothing, so a save by anyone never blanks these and
 * never names a column the database may not have yet (the frontend can go live
 * before the migration does). Empty → NULL.
 */
export function depositFieldsPatch(original, form) {
  const before = depositFormFrom(original);
  const next = {
    payout_deposit_holder_staff_id: form?.holderId || null,
    payout_deposit_account_last4: String(form?.last4 || '').trim() || null,
    payout_deposit_note: String(form?.note || '').trim() || null,
  };
  const was = {
    payout_deposit_holder_staff_id: before.holderId || null,
    payout_deposit_account_last4: before.last4 || null,
    payout_deposit_note: before.note || null,
  };
  const patch = {};
  for (const k of DEPOSIT_FIELDS) if (next[k] !== was[k]) patch[k] = next[k];
  return patch;
}
