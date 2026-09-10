// Worker advances (category 150 "Worker Advances (Repayable)") on a coding line.
//
// A repayable advance is NOT an expense — it is money the company expects back —
// so 150 is a non_expense category. That is correct and must stay that way. What
// makes an advance trackable is the PERSON it went to: a 150 allocation with no
// staff_id is money that left the bank with nobody owing it, which is exactly the
// gap this module closes. The rules here mirror the gift-card rule in
// contractorWelfare.js (category X ⇒ staff required) so the two read alike.
//
// Pure functions only — no React, no Supabase — so they can be unit-tested and
// shared by the Check Register dialog and anything else that codes a payment.

import { accountTypeOf } from "@/lib/financeUtils";
import { byStaffName } from "@/lib/codingSort";

export const WORKER_ADVANCES_CODE = 150;
export const WORKER_ADVANCES_NAME = "Worker Advances (Repayable)";

// Is this expense_category the repayable worker-advance category? Matched on the
// numeric code first; the name is a fallback for a category row whose code was
// never set (payments_ui_category_id in Postgres resolves the same category by
// this exact name).
export function isWorkerAdvanceCategory(category) {
  if (!category) return false;
  if (Number(category.code) === WORKER_ADVANCES_CODE) return true;
  return String(category.name || "").trim().toLowerCase() === WORKER_ADVANCES_NAME.toLowerCase();
}

export function isWorkerAdvanceCategoryId(categories, categoryId) {
  if (!categoryId) return false;
  return isWorkerAdvanceCategory((categories || []).find(c => c.id === categoryId));
}

// A coding line is INVALID when it is coded to 150 but names no staff member.
export function workerAdvanceRowMissingStaff(categories, alloc) {
  return isWorkerAdvanceCategoryId(categories, alloc?.expense_category_id) && !alloc?.staff_id;
}

// Index (0-based) of the first line that breaks the rule, or -1. The caller
// turns it into "Line N" so the operator knows which row to fix.
export function firstWorkerAdvanceLineMissingStaff(categories, allocations) {
  return (allocations || []).findIndex(a => workerAdvanceRowMissingStaff(categories, a));
}

// The save-blocking message for that line, or null when every line is fine.
export function workerAdvanceStaffError(categories, allocations) {
  const idx = firstWorkerAdvanceLineMissingStaff(categories, allocations);
  if (idx < 0) return null;
  return `Line ${idx + 1}: ${WORKER_ADVANCES_CODE} ${WORKER_ADVANCES_NAME} needs a staff member — an advance that isn't attached to a person can't be tracked or repaid`;
}

// Split a flat, already-filtered category list into the two groups the payment
// dropdown shows. Non-expense categories (150 advances, 9xx intercompany / owner
// draw / reimbursables / uncategorized) are legitimately payable by check, but
// they are NOT expenses, so they sit under their own heading rather than being
// mixed into the P&L list where one could be picked by accident.
//
// Income (refund) coding is deliberately NOT routed through here: a refund's
// vocabulary is income-only and unchanged.
export function groupCodingCategories(categories) {
  const expense = [];
  const nonExpense = [];
  for (const c of categories || []) {
    if (accountTypeOf(c) === "non_expense") nonExpense.push(c);
    else expense.push(c);
  }
  return { expense, nonExpense };
}

// Staff offered by the allocation-line picker: ACTIVE staff only, sorted by
// last name. `keepId` keeps the currently-selected staff member in the list even
// if they have since gone inactive, so editing an old check still shows who the
// advance went to instead of silently blanking the field.
export function staffPickerOptions(staff, { keepId = null } = {}) {
  return (staff || [])
    .filter(s => s.status === "active" || (keepId && s.id === keepId))
    .sort(byStaffName);
}

// Display name for a staff member, with their facility in the "#NN Name"
// convention used elsewhere in the app when the facility is known.
export function staffOptionLabel(s, facilityById) {
  const name = (s?.full_name || `${s?.first_name || ""} ${s?.last_name || ""}`).trim() || "Staff";
  const f = s?.assigned_facility_id ? facilityById?.[s.assigned_facility_id] : null;
  if (!f) return name;
  const fname = (f.name || "").replace(/^#\d+\s*/, "").trim();
  const label = f.home_number ? `#${f.home_number} ${fname}` : fname;
  return label ? `${name} · ${label}` : name;
}
