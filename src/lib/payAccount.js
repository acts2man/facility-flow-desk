// ============================================================================
// payAccount — what the hosted pay page knows about the whole ACCOUNT.
//
// A pay link is issued for ONE invoice, but a payer usually owes more than that
// invoice, and until now the page capped them at it: Linda Mendez owed $15,850
// across 14 invoices and her link offered $650. This module holds the pure
// arithmetic behind the two ways out of that, so the page renders and the tests
// assert the same functions.
//
// ⚠️ THIS IS DISPLAY AND VALIDATION. IT DECIDES NOTHING.
// The server re-derives the account from the token on every action, re-checks
// every amount against live balances, and — for a chosen selection — puts it to
// `record_portal_payment(p_dry_run => true)` before Stripe is called at all.
// A browser that skipped every function here changes nothing about what can be
// charged. What these functions buy is a payer seeing the problem while they
// can still fix it, instead of after a round trip.
//
// ── DEFENSIVE BY DESIGN ─────────────────────────────────────────────────────
// This bundle ships through Lovable while pay-portal deploys separately via the
// Supabase CLI, so a published page can be talking to a function that predates
// every field below. Missing or malformed values mean "this invoice is the
// whole account", and the page then behaves exactly as it did before any of
// this existed: pay this invoice, capped at its balance. Same posture as
// pendingPayments.js.
// ============================================================================

const toCents = (raw) => {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

export const money = (cents) =>
  `$${(Number(cents || 0) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

/**
 * The account summary the page shows beside the invoice.
 *
 * `maxPaymentCents` is the CAP, and it is never below the invoice's own balance
 * — an account read that failed server-side must not narrow what a payer may
 * pay for the invoice in front of them.
 */
export function accountSummary(quote) {
  const balanceCents = toCents(quote?.balance_cents);
  const accountCents = Math.max(balanceCents, toCents(quote?.account_balance_cents));
  const rawCount = Number(quote?.account_invoice_count);
  const invoiceCount = Number.isInteger(rawCount) && rawCount > 0 ? rawCount : 1;
  const maxPaymentCents = Math.max(balanceCents, toCents(quote?.max_payment_cents), accountCents);
  return {
    balanceCents,
    accountCents,
    invoiceCount,
    maxPaymentCents,
    /** Is there anything beyond this invoice worth showing or offering? */
    hasArrears: accountCents > balanceCents && invoiceCount > 1,
  };
}

/**
 * Every open invoice on the account, as the chooser lists them.
 *
 * The server sends these in the cascade's own order — oldest first — and that
 * order is preserved rather than re-sorted here: it is the order money lands
 * in, and a list that disagreed with it would mislead about which invoice an
 * extra dollar reaches.
 */
export function accountInvoices(quote) {
  const rows = Array.isArray(quote?.account_invoices) ? quote.account_invoices : [];
  return rows
    .map((row) => ({
      invoiceId: String(row?.invoice_id || ''),
      number: String(row?.number || '(unnumbered)'),
      period: String(row?.period || ''),
      dueDate: row?.due_date || null,
      balanceCents: toCents(row?.balance_cents),
      daysOverdue: Math.max(0, toCents(row?.days_overdue)),
      isLinkInvoice: Boolean(row?.is_link_invoice),
    }))
    .filter((row) => row.invoiceId && row.balanceCents > 0);
}

/** The chooser's opening state: the link's own invoice, at its full balance. */
export function initialSelection(invoices, quote) {
  const selection = {};
  const linkInvoice = invoices.find((inv) => inv.isLinkInvoice);
  if (linkInvoice) {
    selection[linkInvoice.invoiceId] = linkInvoice.balanceCents;
  } else if (invoices.length > 0) {
    // No row is flagged as the link's (an older bundle, or an invoice that fell
    // out of the payable set). Fall back to the balance the quote names rather
    // than preselecting nothing and showing an empty basket.
    const first = invoices[0];
    selection[first.invoiceId] = Math.min(first.balanceCents, toCents(quote?.balance_cents)) || first.balanceCents;
  }
  return selection;
}

/** Cents currently selected across the chooser. */
export function selectionTotalCents(selection) {
  return Object.values(selection || {}).reduce(
    (sum, cents) => sum + (Number.isFinite(Number(cents)) ? Number(cents) : 0),
    0,
  );
}

export function selectedIds(selection) {
  return Object.keys(selection || {}).filter((id) => Number(selection[id]) > 0);
}

/**
 * What is wrong with the current selection, in the payer's words — or null.
 *
 * Mirrors the guards `record_portal_payment` enforces inside the transaction
 * that writes the rows, so the page refuses what the database would refuse
 * rather than sending it to Stripe first.
 */
export function selectionError(selection, invoices, minPaymentCents) {
  const byId = new Map(invoices.map((inv) => [inv.invoiceId, inv]));
  for (const [id, cents] of Object.entries(selection || {})) {
    const invoice = byId.get(id);
    if (!invoice) continue;
    const amount = Number(cents);
    if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) {
      return `Enter an amount for invoice ${invoice.number}.`;
    }
    if (amount > invoice.balanceCents) {
      return `Invoice ${invoice.number} only has ${money(invoice.balanceCents)} outstanding.`;
    }
  }
  const total = selectionTotalCents(selection);
  if (total <= 0) return 'Choose at least one invoice to pay.';
  if (total < minPaymentCents) return `The smallest payment we can take is ${money(minPaymentCents)}.`;
  return null;
}

/**
 * The quiet note — never a block.
 *
 * Paying a newer invoice while an older one sits unpaid is how a balance ages
 * forever, so it is worth saying out loud. It is NOT worth refusing: a
 * conservator settling one specific month for their own accounting has a
 * perfectly good reason, and the portal is not the place to argue with them.
 *
 * Returns the oldest invoice being stepped over, or null.
 */
export function skippedOlderInvoice(selection, invoices) {
  const chosen = new Set(selectedIds(selection));
  const firstChosenAt = invoices.findIndex((inv) => chosen.has(inv.invoiceId));
  if (firstChosenAt <= 0) return null;
  return invoices.slice(0, firstChosenAt).find((inv) => !chosen.has(inv.invoiceId)) || null;
}

/** The selection as pay-portal's `allocations` payload. */
export function allocationsPayload(selection) {
  return selectedIds(selection).map((id) => ({
    invoice_id: id,
    amount_cents: Number(selection[id]),
  }));
}

/**
 * "invoice A ($650.00), invoice B ($850.00)" — the sentence the confirmation
 * and the success screen use to say where the money went.
 */
export function appliedInvoicesSentence(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => `${row?.invoice_number || '(unnumbered)'} (${money(row?.amount_cents)})`)
    .join(', ');
}

/**
 * The one sentence a multi-invoice receipt has to carry.
 *
 * A $1,500 payment shown against three invoices is $1,500 received, not $4,500.
 * The lines are ONE total broken up — say so, or a reconciler goes hunting for
 * deposits that never existed. Same wording as CASCADE_SAME_MONEY_NOTE in
 * src/lib/paymentCascade.js, which says it for the CRM's payment history.
 */
export const SAME_MONEY_NOTE =
  'Same money, applied across invoices — not an additional payment received.';

/** "$1.00" style, for a dollars text field. */
export function centsToInput(cents) {
  return (Number(cents || 0) / 100).toFixed(2);
}

/** A dollars text field back to integer cents; NaN when it is not a number. */
export function inputToCents(raw) {
  const parsed = Math.round(parseFloat(raw) * 100);
  return Number.isFinite(parsed) ? parsed : NaN;
}
