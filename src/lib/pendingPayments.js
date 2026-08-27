// ============================================================================
// pendingPayments — the DISPLAY side of an in-flight bank (ACH) payment.
//
// An ACH debit sits at Stripe status 'processing' for 3-5 business days. No
// accounting_payment row exists until stripe-webhook sees
// payment_intent.succeeded, and accounting_invoice.balance does not move until
// then either. That is deliberate: an ACH debit can still bounce, and posting
// it early would understate the invoice.
//
// So nothing in this module touches a balance or a payment. It turns rows of
// `v_invoice_pending_payment` — the ONE place the "currently pending" predicate
// lives (not yet settled, and younger than the staleness window) — into the
// numbers and words two screens put beside the balance:
//
//   • the family's pay page (/pay/<token>), via pay-portal's `quote`
//   • the CRM invoice view, reading the view directly
//
// Both import from here so they cannot drift into showing a family and the
// billing office two different figures for one invoice.
// ============================================================================

/**
 * The clearing window, in the words both screens use. ACH settlement is 3-5
 * business days; saying so beside the amount is the whole point of the line —
 * "pending" on its own reads as "something went wrong".
 */
export const PENDING_CLEARING_NOTE = 'clearing, 3–5 business days';

/** Cents of care money pending across a set of v_invoice_pending_payment rows. */
export function sumPendingCareCents(rows) {
  if (!Array.isArray(rows)) return 0;
  return rows.reduce((sum, row) => {
    const cents = Number(row?.care_amount_cents);
    return Number.isFinite(cents) ? sum + cents : sum;
  }, 0);
}

/**
 * What the pay page shows beside the balance.
 *
 * `quote` is pay-portal's `quote` response. Both new fields are read
 * DEFENSIVELY: this bundle ships through Lovable while pay-portal deploys
 * separately via the Supabase CLI, so a published page can be talking to a
 * function that predates them. Missing/garbage values mean "nothing pending",
 * and the page then renders exactly what it rendered before this existed.
 *
 * remainingCents is recomputed here rather than trusted blindly for the same
 * reason, and is never negative.
 */
export function paySummary(quote) {
  const balanceCents = toCents(quote?.balance_cents);
  const pendingCents = Math.max(0, Math.min(toCents(quote?.pending_cents), balanceCents));
  const serverRemaining = quote?.remaining_cents;
  const remainingCents = Number.isFinite(Number(serverRemaining))
    ? Math.max(0, Math.min(Number(serverRemaining), balanceCents))
    : Math.max(0, balanceCents - pendingCents);
  return { balanceCents, pendingCents, remainingCents };
}

function toCents(raw) {
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}
