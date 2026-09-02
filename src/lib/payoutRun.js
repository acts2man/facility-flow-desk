// ============================================================================
// Payout run — the register-facing pure helpers.
//
// Everything here is a pure function over rows returned by
// get_payout_run_entries(). No Supabase, no React — so the rules that decide
// what an operator sees before they cut a payment are unit-testable on their
// own (src/lib/__tests__/payoutRun.test.js).
//
// ── SCOPE, AFTER THE #713 REBASE ────────────────────────────────────────────
// src/lib/payoutRunState.js already owns the run STATE MACHINE and the plain
// method/status vocabularies. This module deliberately does NOT restate any of
// that. What lives here is only what exists because marking a worker paid now
// writes the check register: the per-method reference rules, the mapping onto
// check_register.method, and the warnings that say a payment will not
// reconcile.
//
// The money itself is written by mark_disbursement_entry_paid() in Postgres,
// which is also where the method mapping and the memo are authored. The mirrors
// here exist ONLY to tell the operator what is about to be recorded; they never
// decide what gets written.
// ============================================================================

import { PAYMENT_METHODS } from '@/lib/payoutRunState';

// What each method calls its reference, and whether one is required.
//
// A LIVE CHECK always has a number, so that one is required — it is the whole
// point of the register row. Every other method may go in without one: an ACH
// trace or a Zelle confirmation is sometimes only available the next day, and
// cash often has no reference at all. A reference is NEVER validated as
// numeric.
export const METHOD_REFERENCE = {
  live_check:     { referenceLabel: 'Check number',              referenceRequired: true },
  direct_deposit: { referenceLabel: 'ACH trace / confirmation',  referenceRequired: false },
  zelle:          { referenceLabel: 'Confirmation number',       referenceRequired: false },
  cash:           { referenceLabel: 'Receipt reference',         referenceRequired: false },
  other:          { referenceLabel: 'Reference',                 referenceRequired: false },
};

/** The method's reference config. Unknown methods get the neutral default. */
export function methodConfig(value) {
  return METHOD_REFERENCE[value] || { referenceLabel: 'Reference', referenceRequired: false };
}

/** True when this method cannot be recorded without a reference. */
export function referenceRequiredFor(method) {
  return methodConfig(method).referenceRequired;
}

// How each payout method is stored on check_register.method. Mirrors
// payout_register_method() in the migration, one for one — the register says
// 'ach' where the payout run says 'direct_deposit'.
export const REGISTER_METHOD = {
  live_check: 'live_check',
  direct_deposit: 'ach',
  zelle: 'zelle',
  cash: 'cash',
  other: 'other',
};

// The exact sentence the run shows for a worker with no vendor row. The payment
// is still recorded — it is never skipped and no vendor is invented — but
// nothing will match it during reconciliation, and that has to be visible at
// the moment the payment is made rather than discovered in January.
export const NO_VENDOR_WARNING = 'no vendor record — reconciliation will not match this one';

/**
 * Everything wrong with a row that the operator should see BEFORE they mark it
 * paid. Deliberately warnings, not blocks: a payout that cannot reconcile is
 * still a payout that happened, and refusing to record it would put the CRM
 * further from the truth, not closer.
 *
 * The one exception is a missing paying LLC, which Postgres refuses outright —
 * check_register.llc_id is NOT NULL and the LLC is what makes the payment
 * attributable to a 1099 issuer.
 */
export function entryWarnings(row) {
  const out = [];
  if (!row) return out;
  if (!row.vendor_id) out.push(NO_VENDOR_WARNING);
  if (!row.bank_account_id) {
    out.push(`no bank account resolved for ${row.llc_name || row.llc_id || 'this LLC'} — reconciliation will not match this one`);
  }
  if (!row.llc_id) out.push('no paying LLC — this payout cannot be recorded until one is set');
  if (Number(row.net_disbursement) <= 0) out.push('net payout is zero — there is nothing to pay');
  return out;
}

/**
 * True when the row can be marked paid at all.
 *
 * `payment_status` is #713's vocabulary — pending | sent | cleared | returned |
 * voided — and is NULL on every entry that predates it. NULL and 'pending' both
 * mean "never paid"; anything else has already been actioned and must be voided
 * or reissued rather than re-marked. Mirrors the guard in
 * mark_disbursement_entry_paid().
 */
export function canMarkPaid(row) {
  if (!row) return false;
  const status = row.payment_status || 'pending';
  return status === 'pending' && !!row.llc_id && Number(row.net_disbursement) > 0;
}

/** A voided payout is not a payout — it is excluded from the run's totals. */
export function isVoided(row) {
  return row?.payment_status === 'voided';
}

/** Only a payout that actually went out can be voided or reissued. */
export function canVoid(row) {
  if (!row) return false;
  const status = row.payment_status || 'pending';
  return status !== 'pending' && status !== 'voided';
}

/**
 * Client-side mirror of the two hard rules in mark_disbursement_entry_paid():
 * a method is required, and a LIVE CHECK needs its number.
 */
export function validateMarkPaid({ method, reference } = {}) {
  if (!method) return 'Choose how this payout was made.';
  if (!PAYMENT_METHODS.some((m) => m.value === method)) return 'Unknown payment method.';
  if (referenceRequiredFor(method) && !String(reference || '').trim()) {
    return 'A live check needs its check number.';
  }
  return null;
}
