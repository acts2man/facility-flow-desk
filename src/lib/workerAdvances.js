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
import { staffRoleLabel } from "@/lib/staffRoles";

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

// Display name for a staff member in the picker: "Last, First", so the label
// reads in the same order the list is sorted (byStaffName sorts by last name).
// First-name-first labels on a last-name-sorted list read as random order to
// the operator, especially with unfamiliar surnames.
//
// The facility is deliberately NOT part of the label. Most active staff work
// across several homes (verified live: 49 of 82 span more than one company,
// 20 have no enrolment at all), so a single "#NN Home" suffix is wrong or
// misleading for most of the list — and on a worker-advance line it wrongly
// implies the advance belongs to that home. Never append a facility or an LLC.
//
// Same "Last, First" convention as the resident picker on Deposit Matching.
export function staffOptionLabel(s) {
  const first = (s?.first_name || "").trim();
  let last = (s?.last_name || "").trim();
  if (!last) {
    // No last_name: derive it the way byStaffName does — the final token of the
    // full/display name — so the label still matches the sort key.
    const full = (s?.full_name || s?.display_name || first).trim();
    const parts = full.split(/\s+/).filter(Boolean);
    last = parts.pop() || "";
    const rest = parts.join(" ");
    return last ? (rest ? `${last}, ${rest}` : last) : "Staff";
  }
  return first ? `${last}, ${first}` : last;
}

// Labels for a whole option list, keyed by staff id. When two options would
// read identically ("Smith, Ann" twice) each gets a STABLE, non-misleading
// suffix — the HR job title (" · Caregiver") — so they can be told apart.
// Facility and LLC are never used for this (see staffOptionLabel).
export function staffOptionLabels(options) {
  const list = options || [];
  const counts = new Map();
  for (const s of list) {
    const base = staffOptionLabel(s);
    counts.set(base, (counts.get(base) || 0) + 1);
  }
  const labels = new Map();
  for (const s of list) {
    const base = staffOptionLabel(s);
    if (counts.get(base) > 1 && s?.role) {
      labels.set(s.id, `${base} · ${staffRoleLabel(s.role)}`);
    } else {
      labels.set(s.id, base);
    }
  }
  return labels;
}
