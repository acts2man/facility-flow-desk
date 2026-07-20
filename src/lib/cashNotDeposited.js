/**
 * Shared constants + helpers for the "Cash — not deposited" payment flag.
 *
 * A cash-not-deposited payment is a real payment (it settles the resident's
 * invoice) whose cash was taken/kept and will NEVER appear as a bank deposit, so
 * it is excluded from bank reconciliation / deposit matching and tracked for
 * owner-draw vs 1099 disposition. The three columns on accounting_payment are
 * cash_not_deposited (bool), cash_taken_by (text), cash_disposition
 * ('owner_draw' | '1099').
 */

// "Cashed by" choices. Each fixes the accounting disposition; "Other…" reveals a
// free-text name and is treated as a 1099 payout by default.
export const CASHED_BY_OPTIONS = [
  { value: "mark", label: "Mark LaBella (owner draw)", name: "Mark LaBella", disposition: "owner_draw" },
  { value: "javier", label: "Javier Castro (1099)", name: "Javier Castro", disposition: "1099" },
  { value: "other", label: "Other…", name: null, disposition: "1099" },
];

// Friendly label for a stored disposition value.
export function cashDispositionLabel(disposition) {
  if (disposition === "owner_draw") return "Owner Draw";
  if (disposition === "1099") return "1099";
  return "—";
}

/**
 * Reverse a stored payment's cash fields back into the picker's UI state so an
 * already-tagged payment re-opens with the right "Cashed by" choice selected.
 * @returns {{ choice: string, other: string }}
 */
export function deriveCashedByChoice(payment) {
  if (!payment?.cash_not_deposited) return { choice: "", other: "" };
  const name = payment.cash_taken_by || "";
  const match = CASHED_BY_OPTIONS.find((o) => o.name && o.name === name);
  if (match) return { choice: match.value, other: "" };
  return { choice: "other", other: name };
}
