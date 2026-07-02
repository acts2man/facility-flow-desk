/**
 * Intercompany-transfer amount entry-cap — PURE helpers, no imports.
 *
 * A transfer can never apply more than the TARGET INVOICE'S CURRENT OPEN
 * BALANCE. The cap is ALWAYS the selected invoice's balance — never an
 * account-level or total-owing figure, and never the transfer amount itself.
 *
 * Kept in its own dependency-free module (no base44 / no window) so the field
 * validation, the mutation backstop, AND the unit tests all share identical
 * logic and the tests can run in the node test environment.
 */

// Float slack so an exact-balance amount is allowed but a real cent over is not.
export const AMOUNT_CAP_EPSILON = 0.005;

// Parse a possibly-string amount to a finite number; anything non-numeric → 0.
export function parseTransferAmount(amount) {
  const n = typeof amount === "number" ? amount : parseFloat(amount);
  return Number.isFinite(n) ? n : 0;
}

// The cap for an invoice = its open balance as a finite number, or null when the
// balance is unknown (invoice not loaded / no balance field). null means
// "cannot verify" — callers MUST NOT allow a save until it resolves.
export function invoiceBalanceCap(invoice) {
  if (!invoice) return null;
  const raw = invoice.balance;
  // Number(null) === 0 and Number("") === 0, so guard blank/absent explicitly —
  // an unknown balance must be null (unverifiable), never a 0 cap.
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

// True only when the cap is KNOWN and the amount exceeds it (beyond epsilon).
// Unknown cap → false here (no scary "over" message while loading); the separate
// `invoiceBalanceCap(...) != null` check is what gates submission in that case.
export function isTransferOverCap(amount, invoice) {
  const cap = invoiceBalanceCap(invoice);
  if (cap == null) return false;
  return parseTransferAmount(amount) > cap + AMOUNT_CAP_EPSILON;
}
