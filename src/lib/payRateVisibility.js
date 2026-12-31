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

// SECOND, SEPARATE flag: may the viewer receive an adjustment AMOUNT?
//
// An adjustment amount is an EXPENSE against a named worker (a Lyft ride, a TB
// test), not a wage — see canCreatePayrollAdjustment in permissions.js. The
// roles that record those expenses (home_director / compliance_manager) must be
// able to read the outstanding ones, or the duplicate guard in
// PayrollAdjustmentDialog renders every existing adjustment as $0.00 and quietly
// stops being a guard at all.
//
// It is a distinct flag rather than a widening of _canViewPayRates so that
// nothing else in PAY_RATE_STRIP_COLUMNS moves with it: rates, gross, net and
// the batch totals stay keyed to the pay-rate flag alone. Same fail-CLOSED
// default (false = strip).
let _canViewAdjustmentAmounts = false;

// THIRD flag: does the viewer WRITE the real pay-bearing staff tables (staffTables.js)? Normally the same as the read
// flag. A login with the database's full-Payroll grant (payroll_full_grant) reads the real tables but may not update
// them, so its staff saves keep going through the editor views. Defaults to the read flag; fail-closed false.
let _writesPayTables = false;

/** Set by AuthContext whenever the effective functional role changes. canWrite defaults to canView. */
export function setPayRateVisibility(canView, canWrite = canView) {
  _canViewPayRates = !!canView;
  _writesPayTables = !!canWrite;
}

/** True when the current viewer writes the real staff tables (pay columns included). */
export function getPayRateWriteAccess() {
  return _writesPayTables;
}

/** True when the current viewer may receive pay-rate / payout columns. */
export function getPayRateVisibility() {
  return _canViewPayRates;
}

/** Set by AuthContext alongside setPayRateVisibility. */
export function setAdjustmentAmountVisibility(canView) {
  _canViewAdjustmentAmounts = !!canView;
}

/** True when the current viewer may receive staff_payroll_adjustment.amount. */
export function getAdjustmentAmountVisibility() {
  return _canViewAdjustmentAmounts;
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
    // Worker classification (1099 vs owner_draw). Not a wage figure, but it sits
    // with payment_method and payout_llc_override — payroll attributes that are
    // not amounts yet still belong to the pay-rate tier. Nothing outside the
    // page-gated payout summary reads it, so stripping it costs nothing.
    "default_payout_type",
    // Deposit into another person's account: whose bank account receives the
    // payout, its last 4 and a note. Payroll attributes like the override —
    // the edit screen shows them to payroll roles only.
    "payout_deposit_holder_staff_id",
    "payout_deposit_account_last4",
    "payout_deposit_note",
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
  //
  // NOTE this entry is the ONE table gated on _canViewAdjustmentAmounts rather
  // than on _canViewPayRates — see columnsToStrip below. An adjustment amount is
  // an expense, not a wage, so the roles that record expenses can read it while
  // remaining fully stripped of rates, gross, net and batch totals.
  //
  // ...with ONE row-level exception, also in columnsToStrip: a row carrying a
  // non-null days_count. See EXTRA DAYS below.
  staff_payroll_adjustment: ["amount"],
};

// ── Audit: Timecard Approval (facility-scoped reviewers) ────────────────────
// /timecard-approval is now reachable by home_director and compliance_manager
// ("Team Lead"), who do NOT hold canViewPayRates (see lib/timecardApprovalAccess.js).
// Every table that queue fetches was checked against this strip list:
//
//   staff                   → pay_rate & friends STRIPPED above. ✔
//   staff_payroll_adjustment→ amount readable ONLY to canCreatePayrollAdjustment
//                             (permissions.js), which is the pay-rate tier PLUS
//                             home_director / compliance_manager — the seats that
//                             record the expense. Stripped for everyone else.
//                             The dialog that reads it is gated on the same
//                             predicate, and home-scoped per row. ✔
//   timecard                → carries NO monetary column. pay_days / double_shift
//                             are a rate MULTIPLIER and a boolean, never a
//                             dollar figure (this is why canApproveDoubleShift
//                             already includes home_director). ✔
//   facility / llc_sender / pay_period / schedule_assignment / user_facility_access
//                           → no wage or payout column exists on any of them. ✔
//
// The only PDF the page can produce is render-timesheet-pdf type='daily', which
// renders times and the signed certification and contains no money. The type
// ='period' sheet DOES print rate and totals — it is NOT reachable from this
// page, and must not be added to it without a canViewPayRates gate.
//
// If you add a money-bearing column to any table above, add it to
// PAY_RATE_STRIP_COLUMNS in the SAME edit.

// ── EXTRA DAYS: why one adjustment row is stripped harder than the rest ──────
// The #609 reasoning — "an adjustment amount is an EXPENSE (a Lyft ride, a TB
// test) and reveals nothing about earnings" — is sound for a row entered in
// DOLLARS. It collapses for a row entered in DAYS.
//
// An Extra Days Payout row stores days_count alongside amount, and amount is
// exactly days_count x the caregiver's daily rate. A viewer who entered 2 days
// and reads back $340.00 has divided out a $170/day rate to the cent. That is
// the pay rate this whole module exists to keep from them, arriving through the
// one column #609 opened.
//
// So the rule is row-level, not table-level: when days_count is non-null and
// the viewer lacks canViewPayRates, amount is stripped no matter what the
// adjustment flag says. days_count itself stays — "2 days" is what the viewer
// typed and carries no rate — so the UI has something truthful to render.
// Stripping HERE, at the same layer #609 unstripped it, means a component that
// forgets the rule simply has no amount to leak.

/**
 * Remove pay/payout columns from a single row when the viewer lacks the
 * permission. Returns the row untouched when the viewer is authorized, when the
 * table has no protected columns, or when the row carries none of them (so the
 * common path allocates nothing).
 */
export function stripPayFields(table, row) {
  const cols = columnsToStrip(table, row);
  if (!cols.length || !row || typeof row !== "object") return row;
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
  if (!mayStrip(table)) return rows || [];
  return (rows || []).map((r) => stripPayFields(table, r));
}

/**
 * True when `table` could strip ANY column for the current viewer. Cheap
 * table-level pre-check so the authorized path skips the per-row map entirely.
 *
 * staff_payroll_adjustment cannot be decided from the flags alone (a days-based
 * row strips even for a viewer the adjustment flag would clear), so anything
 * short of canViewPayRates has to be examined row by row.
 */
function mayStrip(table) {
  if (table === ADJUSTMENT_TABLE) return !_canViewPayRates;
  if (_canViewPayRates) return false;
  return (PAY_RATE_STRIP_COLUMNS[table] || EMPTY).length > 0;
}

/**
 * The columns to remove from `table` for the CURRENT viewer — the one place the
 * two flags are combined.
 *
 * staff_payroll_adjustment.amount answers to its own flag
 * (_canViewAdjustmentAmounts) because an adjustment amount is an expense, not a
 * wage; every other table answers to _canViewPayRates alone. A viewer who holds
 * neither flag is stripped exactly as before this split.
 *
 * EXCEPT a row with a non-null days_count, where amount IS the rate multiplied
 * out and the expense argument does not hold — see the EXTRA DAYS note above.
 * Only canViewPayRates clears that row.
 */
function columnsToStrip(table, row) {
  if (table === ADJUSTMENT_TABLE) {
    if (_canViewPayRates) return EMPTY;
    if (isDaysBasedRow(row)) return ADJUSTMENT_COLUMNS;
    return _canViewAdjustmentAmounts ? EMPTY : ADJUSTMENT_COLUMNS;
  }
  if (_canViewPayRates) return EMPTY;
  return PAY_RATE_STRIP_COLUMNS[table] || EMPTY;
}

/**
 * True when this adjustment row was entered as DAYS (days_count non-null), so
 * its amount divides straight back into a daily rate.
 *
 * Fail-CLOSED on anything unreadable: a non-object row, or a days_count that is
 * present but not a number, is treated as days-based. Guessing "dollars" on a
 * row we cannot parse is the guess that leaks.
 */
export function isDaysBasedRow(row) {
  if (!row || typeof row !== "object") return true;
  const d = row.days_count;
  if (d === null || d === undefined) return false;
  return true;
}

const EMPTY = Object.freeze([]);
const ADJUSTMENT_TABLE = "staff_payroll_adjustment";
const ADJUSTMENT_COLUMNS = PAY_RATE_STRIP_COLUMNS[ADJUSTMENT_TABLE];
