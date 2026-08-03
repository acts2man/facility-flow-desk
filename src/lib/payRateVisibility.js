// ============================================================================
// Pay-rate visibility — the FETCH-LEVEL enforcement for pay rates & payout data.
//
// UI gating (hiding a field in a component) is not enough: if the API response
// carries pay_rate, it is readable in the browser network tab. This module is
// the shared, fail-CLOSED guard that strips pay/payout columns from data BEFORE
// it reaches components, for viewers who lack the pay-rate permission.
//
// The single permission concept is `canViewPayRates` (permissions.js). Only the
// Owner/Executive tier holds it. This module mirrors that decision into a
// process-wide flag that the stateless Supabase data adapter (supabaseEntities.js)
// and the direct scheduling queries (schedulingData.js) consult on every read.
//
//   AuthContext  --setPayRateVisibility(canViewPayRates(effectiveRole))-->  flag
//   data layer   --stripPayFields(table, row) when !flag-->  columns removed
//
// The flag defaults to FALSE (deny) so a race during auth bootstrap can never
// leak a rate: worst case an authorized viewer briefly sees a stripped value
// until the flag resolves, which AuthContext sets synchronously in render to
// avoid even that.
// ============================================================================

// Process-wide flag. false = do NOT expose pay rates (the safe default).
let _canViewPayRates = false;

/** Set by AuthContext whenever the effective functional role changes. */
export function setPayRateVisibility(canView) {
  _canViewPayRates = !!canView;
}

/** True when the current viewer may receive pay-rate / payout columns. */
export function getPayRateVisibility() {
  return _canViewPayRates;
}

// Columns removed from each table's rows on read when the viewer lacks the
// permission. Keyed by Supabase TABLE name (post ENTITY_ALIASES).
//
// Deliberately scoped to pure wage / payout data:
//   • staff / staff_role_assignment — the caregiver pay rate + its schedule.
//   • disbursement_batch / disbursement_entry — computed payout amounts.
// The `vendor` table is intentionally NOT listed: it carries no wage column, it
// is read directly by expense-coding / bank-reconciliation / payee-matching
// (accounting roles that do not hold canViewPayRates), and stripping it globally
// would break those workflows. Contractor pay exposure is instead handled by
// page-gating the Contractors view to canViewPayRates.
export const PAY_RATE_STRIP_COLUMNS = {
  staff: [
    "pay_rate",
    "pay_rate_type",
    "pay_frequency",
    "pay_cycle_start_date",
    "pay_one_time_date",
    "payment_method",
    "payout_llc_override",
  ],
  staff_role_assignment: [
    "pay_rate",
    "pay_rate_type",
    "pay_frequency",
    "pay_cycle_start_date",
    "pay_one_time_date",
  ],
  // net_disbursement / adjustments_total and their batch-level totals are payout
  // money exactly like gross — they MUST be stripped alongside it, or the net a
  // non-payroll viewer cannot see as gross leaks straight back through the net.
  disbursement_entry: ["rate", "gross_disbursement", "pay_basis", "adjustments_total", "net_disbursement"],
  disbursement_batch: ["total_gross", "total_adjustments", "total_net"],
  // A payroll adjustment IS a dollar amount against a named worker. Everything
  // that reveals the figure is stripped; the row itself (who/when/which LLC)
  // stays readable so non-payroll screens can still tell one exists.
  staff_payroll_adjustment: ["amount"],
};

/**
 * Remove pay/payout columns from a single row when the viewer lacks the
 * permission. Returns the row untouched when the viewer is authorized, when the
 * table has no protected columns, or when the row carries none of them (so the
 * common path allocates nothing).
 */
export function stripPayFields(table, row) {
  if (_canViewPayRates) return row;
  const cols = PAY_RATE_STRIP_COLUMNS[table];
  if (!cols || !row || typeof row !== "object") return row;
  let out = row;
  for (const c of cols) {
    if (c in out) {
      if (out === row) out = { ...row };
      delete out[c];
    }
  }
  return out;
}

/** Array form of stripPayFields. */
export function stripPayList(table, rows) {
  if (_canViewPayRates || !PAY_RATE_STRIP_COLUMNS[table]) return rows || [];
  return (rows || []).map((r) => stripPayFields(table, r));
}
