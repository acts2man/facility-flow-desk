/**
 * invoiceFormGuards — shared guards for the manual invoice create/edit forms
 * (InvoiceFormDialog "Generate Invoice" and CreateLegacyInvoiceDialog
 * "Create Legacy Invoice").
 *
 * Two production incidents drive this module:
 *
 * 1. 2026-08-27 — a $150 "Transportation to the DMV" charge was saved as a
 *    billable invoice and emailed to a conservator. Transportation is a PNI
 *    (personal-needs) charge; the ten prior transportation charges had all been
 *    recorded against the resident's PNI ledger. Nothing warned anyone. The
 *    invoice was voided and the charge moved to pni_transaction.
 *    → detectPniCategory() surfaces an ADVISORY notice. It never blocks a save:
 *      there are legitimate exceptions (a contracted transportation line billed
 *      to a payer), so the operator decides.
 *
 * 2. Invoices were saved with no billing period. 16 live rows have no
 *    period_start / period_end and cannot be grouped, aged, or matched to a
 *    remittance line. The database now REJECTS such rows on INSERT (trigger
 *    invoice_import_integrity), so the form has to catch it first — otherwise
 *    the operator gets a raw Postgres error.
 *    → validateInvoicePeriod() is a HARD gate (Save disabled), and
 *      friendlyInvoiceSaveError() maps the DB-side rejection to plain English
 *      for the case where something slips past the client check.
 *
 * The DB trigger only fires on INSERT, and historical rows predate it, so an
 * existing period-less invoice still LOADS and is editable — the requirement is
 * enforced on save, not on load.
 */

/**
 * Descriptions/line items that are normally paid out of the resident's personal
 * needs account (PNI), not invoiced to a payer.
 *
 * SINGLE SOURCE OF TRUTH — edit this list here and both invoice forms follow.
 * Matched case-insensitively on WHOLE WORDS, so "ride" does not fire on
 * "pride" and "food" does not fire on "seafood".
 */
export const PNI_CATEGORY_TERMS = [
  "transportation",
  "transport",
  "uber",
  "lyft",
  "ride",
  "DMV",
  "food",
  "groceries",
  "clothing",
  "haircut",
  "barber",
  "salon",
  "toiletries",
  "personal supplies",
];

/** The advisory shown above Save when a PNI term is matched. */
export const PNI_WARNING_MESSAGE =
  "Transportation charges are usually recorded against the resident's personal " +
  "needs account (PNI), not billed as an invoice. Record as a PNI purchase instead?";

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// One whole-word, case-insensitive alternation over PNI_CATEGORY_TERMS. Spaces
// inside a phrase ("personal supplies") match any run of whitespace.
const PNI_TERM_PATTERN = new RegExp(
  `\\b(?:${PNI_CATEGORY_TERMS.map(t => escapeRegExp(t).replace(/\s+/g, "\\s+")).join("|")})\\b`,
  "gi"
);

/**
 * Which PNI terms appear in a single string? Returns lowercased, de-duplicated
 * matches in first-seen order; [] for empty/non-string input.
 */
export function matchPniTerms(text) {
  if (!text || typeof text !== "string") return [];
  const found = [];
  const seen = new Set();
  // lastIndex must be reset — the pattern is module-level and /g is stateful.
  PNI_TERM_PATTERN.lastIndex = 0;
  let m;
  while ((m = PNI_TERM_PATTERN.exec(text)) !== null) {
    const term = m[0].toLowerCase().replace(/\s+/g, " ");
    if (!seen.has(term)) { seen.add(term); found.push(term); }
    if (m.index === PNI_TERM_PATTERN.lastIndex) PNI_TERM_PATTERN.lastIndex++; // zero-width guard
  }
  return found;
}

/**
 * Scan an in-progress invoice for PNI-category charges.
 *
 * @param {object} input
 * @param {string} [input.description] free-text (notes / header description)
 * @param {Array}  [input.lines] line items — each { description, amount } (any
 *                 extra fields ignored; `amount` may be a string)
 * @returns {{ matched: boolean, terms: string[], lineIndexes: number[],
 *             amount: number, description: string }}
 *          `amount` and `description` describe the MATCHED lines only (falling
 *          back to the header description when no line matched) and are what a
 *          "Record as PNI purchase" hand-off should prefill.
 */
export function detectPniCategory({ description = "", lines = [] } = {}) {
  const terms = [];
  const lineIndexes = [];
  let amount = 0;
  const matchedDescriptions = [];

  const addTerms = (found) => {
    for (const t of found) if (!terms.includes(t)) terms.push(t);
  };

  (lines || []).forEach((line, idx) => {
    const found = matchPniTerms(line?.description || "");
    if (found.length === 0) return;
    addTerms(found);
    lineIndexes.push(idx);
    amount += parseFloat(line?.amount) || 0;
    if (line?.description) matchedDescriptions.push(line.description.trim());
  });

  addTerms(matchPniTerms(description || ""));

  return {
    matched: terms.length > 0,
    terms,
    lineIndexes,
    amount: Math.round(amount * 100) / 100,
    description: matchedDescriptions.join("; ") || (description || "").trim(),
  };
}

/**
 * Billing period gate. period_start and period_end are REQUIRED on any
 * non-void invoice, and the period must not run backwards.
 *
 * Void invoices are exempt: they carry no billable period and exist only as a
 * cancelled record.
 *
 * @returns {{ valid: boolean, exempt: boolean, periodStartError: string|null,
 *             periodEndError: string|null, message: string|null }}
 */
export function validateInvoicePeriod({ period_start, period_end, status } = {}) {
  const exempt = String(status || "").toLowerCase() === "void";
  const start = (period_start || "").trim();
  const end = (period_end || "").trim();

  if (exempt) {
    return { valid: true, exempt: true, periodStartError: null, periodEndError: null, message: null };
  }

  let periodStartError = null;
  let periodEndError = null;

  if (!start) {
    periodStartError = "Period Start is required — an invoice without a billing period can't be aged or matched to a payment.";
  }
  if (!end) {
    periodEndError = "Period End is required — an invoice without a billing period can't be aged or matched to a payment.";
  }
  if (!periodStartError && !periodEndError && end < start) {
    periodEndError = "Period End must be on or after Period Start.";
  }

  const message = periodStartError || periodEndError;
  return {
    valid: !message,
    exempt: false,
    periodStartError,
    periodEndError,
    message,
  };
}

// The DB-side guard (trigger invoice_import_integrity) fires on INSERT when a
// non-void invoice arrives with no period. Recognise it by the trigger name or
// by a period column named in the message, so the operator never sees raw SQL.
const PERIOD_TRIGGER_PATTERN = /invoice_import_integrity|period_start|period_end/i;

/**
 * Turn a save failure into something an accountant can act on. Returns the
 * original message untouched for errors we don't recognise.
 */
export function friendlyInvoiceSaveError(err) {
  const raw = [
    err?.response?.data?.error,
    err?.response?.data?.message,
    err?.message,
    err?.details,
    err?.hint,
  ].filter(Boolean).join(" ");

  if (!raw) return "Could not save the invoice. Please try again.";

  if (PERIOD_TRIGGER_PATTERN.test(raw)) {
    return "This invoice needs a billing period. Set Period Start and Period End, then save again.";
  }

  return err?.response?.data?.error || err?.response?.data?.message || err?.message || String(raw);
}

/**
 * Build the query string that hands a would-be PNI charge to the resident's PNI
 * tab with the purchase dialog open and prefilled.
 * Consumed by PniTab (see the `pni_new` deep-link there).
 */
export function pniPurchaseHandoffUrl(residentId, { amount, date, description } = {}) {
  const params = new URLSearchParams({ tab: "billing", sub: "pni", pni_new: "purchase" });
  if (amount != null && Number(amount) > 0) params.set("pni_amount", String(amount));
  if (date) params.set("pni_date", date);
  if (description) params.set("pni_description", description);
  return `/residents/${residentId}?${params.toString()}`;
}
