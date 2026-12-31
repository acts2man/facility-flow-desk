// Which database object a seat reads and writes for `staff` and `staff_role_assignment`.
//
// Pay rate, payment method, payout and tax-ID-last-4 columns are held by the pay-rate seats only (canViewPayRates:
// app_manager, executive_director, office_manager), and the DATABASE enforces it (migration *_rls_people_staff_pay.sql):
//   * those seats keep reading and writing the real tables, byte for byte as before;
//   * every other seat reads the `*_directory` view (same rows, no pay / payout / tax-ID-last-4 columns, plus has_* yes/no flags)
//     and writes through the gated `*_editor` view (it can only touch the non-pay columns).
// The browser flag is the viewer's EFFECTIVE role ("View as" included). The database always uses the REAL login, so the
// database is never stricter than this flag for the real seat, and never looser than the page for an impersonated one.
import { getPayRateVisibility, getPayRateWriteAccess } from "@/lib/payRateVisibility";

export const STAFF_DIRECTORY = {
  staff: "staff_directory",
  staff_role_assignment: "staff_role_assignment_directory",
};
export const STAFF_EDITOR = {
  staff: "staff_editor",
  staff_role_assignment: "staff_role_assignment_editor",
};

// Columns that exist only on the real tables (the pay-rate tier). Removed from a non-pay seat's WRITE payload: they could not have
// received a value (the read side never carried them), and the editor view has no such column.
export const PAY_ONLY_COLUMNS = {
  staff: [
    "pay_rate", "pay_rate_type", "pay_frequency", "pay_cycle_start_date", "pay_one_time_date",
    "payment_method", "payout_llc_override", "default_payout_type",
    "payout_deposit_holder_staff_id", "payout_deposit_account_last4", "payout_deposit_note",
    "tax_id_last4",
  ],
  staff_role_assignment: [
    "pay_rate", "pay_rate_type", "pay_frequency", "pay_cycle_start_date", "pay_one_time_date",
  ],
};

/** True when the current viewer reads the real pay-bearing tables. */
export const readsPayTables = () => getPayRateVisibility();
/** True when the current viewer writes the real pay-bearing tables (a full-Payroll grant reads them but does not). */
export const writesPayTables = () => getPayRateWriteAccess();

/** Table (or view) to READ for this viewer. Tables other than the two staff tables come back unchanged. */
export function readTableFor(table) {
  return STAFF_DIRECTORY[table] && !readsPayTables() ? STAFF_DIRECTORY[table] : table;
}

/** Table (or view) to WRITE for this viewer. */
export function writeTableFor(table) {
  return STAFF_EDITOR[table] && !writesPayTables() ? STAFF_EDITOR[table] : table;
}

/** Drop pay-only keys from a write payload for a viewer who writes through the editor view. */
export function sanitizeWritePayload(table, row) {
  if (!STAFF_EDITOR[table] || writesPayTables() || !row || typeof row !== "object") return row;
  const drop = new Set(PAY_ONLY_COLUMNS[table] || []);
  return Object.fromEntries(Object.entries(row).filter(([k]) => !drop.has(k)));
}

/**
 * "Has a pay rate set" as a yes/no filter that works for both kinds of viewer, WITHOUT ever selecting the amount.
 *   pay seat:   q.not("pay_rate", "is", null)   on the real table
 *   other seat: q.eq("has_pay_rate", true)      on the directory view
 */
export function filterHasPayRate(q) {
  return readsPayTables() ? q.not("pay_rate", "is", null) : q.eq("has_pay_rate", true);
}
