// The payout-run state machine, and the small rules the payout-run screen needs
// to decide what it may offer.
//
// Kept pure and import-free so vitest can exercise it without a Supabase client
// — see src/lib/__tests__/payoutRunState.test.js.
//
// ── THIS IS THE CONVENIENCE COPY ────────────────────────────────────────────
// The ENFORCING copy is public.payout_run_next_state() in
// supabase/migrations/20260902130300_payout_run_state_machine.sql, which every
// payout_run_* function consults before it writes. Disabling a button here is a
// courtesy; the database is what actually refuses. If the two ever disagree the
// database wins, and that is the correct outcome.

/** The four states a payout run moves through, in order. */
export const PAYOUT_RUN_STATES = ['draft', 'approved', 'paid', 'closed'];

// 703 historical disbursement_batch rows carry this status. It is NOT a state
// in this machine: a legacy batch predates payment tracking entirely and is
// never advanced, closed, or shown as a run in progress.
export const LEGACY_BATCH_STATUS = 'exported';

/**
 * The only legal successor of a state.
 * @param {string|null|undefined} from
 * @returns {string|null} the next state, or null if there isn't one
 */
export function nextPayoutRunState(from) {
  const i = PAYOUT_RUN_STATES.indexOf(from);
  if (i < 0 || i === PAYOUT_RUN_STATES.length - 1) return null;
  return PAYOUT_RUN_STATES[i + 1];
}

/**
 * Whether a run may move directly from one state to another. Only single steps
 * forward are legal — a draft can never jump to paid, and nothing moves back.
 */
export function canTransition(from, to) {
  return to != null && nextPayoutRunState(from) === to;
}

/** True for the legacy status carried by pre-2026-07-21 batches. */
export function isLegacyBatchStatus(status) {
  return status === LEGACY_BATCH_STATUS;
}

/**
 * A run that has never been built has no status at all. Everything downstream
 * treats that as "not started" rather than as a state.
 */
export function isRunStarted(status) {
  return PAYOUT_RUN_STATES.includes(status);
}

/**
 * Payments may be recorded once amounts are locked, and go on being recorded
 * while the run sits at 'paid' — a run is paid one worker or one group at a
 * time, and the last entry is what tips the run over.
 */
export function canRecordPayments(status) {
  return status === 'approved' || status === 'paid';
}

const STATE_LABELS = {
  draft: 'Draft',
  approved: 'Approved',
  paid: 'Paid',
  closed: 'Closed',
  [LEGACY_BATCH_STATUS]: 'Exported (legacy)',
};

/** Human label for a run state. Unknown values pass through unchanged. */
export function payoutRunStateLabel(status) {
  if (!status) return 'Not started';
  return STATE_LABELS[status] || status;
}

/**
 * The action a run in this state is waiting for, phrased as the button that
 * performs it. Null when there is nothing to do.
 */
export function payoutRunNextActionLabel(status) {
  if (!isRunStarted(status)) return 'Build draft run';
  switch (status) {
    case 'draft': return 'Approve amounts';
    case 'approved': return 'Record payments';
    case 'paid': return 'Close period';
    default: return null;
  }
}

// Payment methods a payout can be recorded under. These are exactly the values
// disbursement_entry_payment_method_chk allows.
export const PAYMENT_METHODS = [
  { value: 'direct_deposit', label: 'Direct Deposit' },
  { value: 'live_check', label: 'Live Check' },
  { value: 'cash', label: 'Cash' },
  { value: 'zelle', label: 'Zelle' },
  { value: 'other', label: 'Other' },
];

// Exactly the values disbursement_entry_payment_status_chk allows.
export const PAYMENT_STATUSES = [
  { value: 'pending', label: 'Pending' },
  { value: 'sent', label: 'Sent' },
  { value: 'cleared', label: 'Cleared' },
  { value: 'returned', label: 'Returned' },
  { value: 'voided', label: 'Voided' },
];

const METHOD_LABELS = Object.fromEntries(PAYMENT_METHODS.map((m) => [m.value, m.label]));

/** Human label for a payment method code. */
export function paymentMethodLabel(method) {
  if (!method) return '—';
  return METHOD_LABELS[method] || String(method).replace(/_/g, ' ');
}

/**
 * The method to pre-select for one worker: whatever they were already paid
 * under on this run, else their standing staff.payment_method, else nothing.
 * Always overridable — a direct-deposit worker is sometimes handed a check.
 */
export function defaultMethodForEntry(entry) {
  return entry?.payment_method || entry?.default_method || null;
}

/** An entry is still waiting on a payment while its status is 'pending'. */
export function isAwaitingPayment(entry) {
  return (entry?.payment_status || 'pending') === 'pending';
}

/**
 * Split a run's entries into the direct-deposit group (which goes out in one
 * action) and everyone else (entered individually, because each live check
 * carries its own number). Only entries still awaiting payment are offered.
 *
 * A worker with no method on file lands in `individual`: guessing that no
 * method means direct deposit is how somebody gets missed.
 */
export function splitEntriesForPayment(entries) {
  const awaiting = (entries || []).filter(isAwaitingPayment);
  const directDeposit = [];
  const individual = [];
  for (const e of awaiting) {
    if (defaultMethodForEntry(e) === 'direct_deposit') directDeposit.push(e);
    else individual.push(e);
  }
  return { awaiting, directDeposit, individual };
}
