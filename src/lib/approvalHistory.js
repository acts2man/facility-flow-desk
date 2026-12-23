/**
 * Approval history: the rules behind the Tasks page "Approval history" tab, the
 * "who it is about" fields on an approval request, and the accountant's read of
 * money approvals. PURE (no React, no data layer) so it is unit-testable.
 *
 * Twins in supabase/migrations/20261223050000_approval_regarding_and_holiday_pay.sql:
 *   - REGARDING_KINDS          = the task_regarding_kind_check list
 *   - isMoneyApproval()        = public.approval_is_money(category, amount)
 *   - MONEY_APPROVAL_READER_ROLES = the role list in public.can_view_money_approvals()
 * approvalHistory.test.js fails if a twin drifts. Change both sides together.
 */

import { isApprovalRequest, isExtensionApproval, approvalCategoryLabel } from "./taskApprovals";

/** Who an approval request is about. `staff` = pick a staff record; `user` = pick a CRM login. */
export const REGARDING_KINDS = [
  { value: "caregiver", label: "Caregiver", picks: "staff" },
  { value: "overseer", label: "Administrator Overseer", picks: "staff" },
  { value: "office_staff", label: "Office staff", picks: "staff" },
  { value: "leadership", label: "Upper management / leadership", picks: "staff_or_user" },
  { value: "resident", label: "Resident", picks: "resident" },
];

export function regardingKindLabel(kind) {
  return REGARDING_KINDS.find((k) => k.value === kind)?.label || "";
}

/** Categories that carry no money unless an amount is typed (SQL: approval_is_money). */
const NO_MONEY_UNLESS_AMOUNT = new Set(["policy_exception", "other"]);

/**
 * Whether an approval request is about money: every finance / purchasing / people
 * category, plus "policy exception" / "other" when an amount above $0 was entered.
 * Extension requests never are.
 */
export function isMoneyApproval(task) {
  if (!task) return false;
  const cat = task.approval_category || "";
  if (cat === "task_extension") return false;
  if (cat && !NO_MONEY_UNLESS_AMOUNT.has(cat)) return true;
  return Number(task.approval_amount) > 0;
}

/** Roles (primary OR additional, like the database's _has_functional_role) that read every money approval. */
export const MONEY_APPROVAL_READER_ROLES = ["accounting_manager"];

export function canViewMoneyApprovals({ functionalRole, additionalRoles = [] } = {}) {
  return [functionalRole, ...(additionalRoles || [])].filter(Boolean)
    .some((r) => MONEY_APPROVAL_READER_ROLES.includes(r));
}

/** Read-only extra visibility for the accountant seats: a money approval request. */
export function isMoneyApprovalForReader(task, isReader) {
  return !!isReader && isApprovalRequest(task) && isMoneyApproval(task);
}

/** Status chips. A decline is stored as status "rework" (see taskApprovals.js). */
export const HISTORY_STATUSES = [
  { value: "all", label: "All" },
  { value: "waiting", label: "Waiting" },
  { value: "approved", label: "Approved" },
  { value: "declined", label: "Declined" },
];

export function historyStatus(task) {
  if (task?.status === "approved") return "approved";
  if (task?.status === "rework" || task?.status === "cancelled") return "declined";
  return "waiting";
}

/** The approval requests the history tab lists (extension requests have their own screens). */
export function approvalHistoryRows(tasks) {
  return (tasks || []).filter((t) => isApprovalRequest(t) && !isExtensionApproval(t));
}

/** Display name of who the request is about ("" when nobody). */
export function regardingName(task, { staffNameFor, userNameFor, residentNameFor } = {}) {
  if (!task) return "";
  if (task.regarding_staff_id && staffNameFor) return staffNameFor(task.regarding_staff_id) || "";
  if (task.regarding_user_id && userNameFor) return userNameFor(task.regarding_user_id) || "";
  if (task.regarding_kind === "resident" && task.resident_id && residentNameFor) return residentNameFor(task.resident_id) || "";
  return "";
}

const norm = (v) => String(v || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/**
 * Filter + sort the history. filters: { status, category, submittedBy, approvedBy,
 * regardingKind, search } where "all"/"" means no filter. names: { nameFor (login id),
 * staffNameFor, userNameFor, residentNameFor }. Newest first.
 */
export function filterApprovalHistory(rows, filters = {}, names = {}) {
  const { status = "all", category = "all", submittedBy = "all", approvedBy = "all", regardingKind = "all", search = "" } = filters;
  const words = norm(search).split(/\s+/).filter(Boolean);
  return (rows || [])
    .filter((t) => status === "all" || historyStatus(t) === status)
    .filter((t) => category === "all" || t.approval_category === category)
    .filter((t) => submittedBy === "all" || t.assigned_by === submittedBy)
    .filter((t) => approvedBy === "all" || t.approved_by === approvedBy)
    .filter((t) => regardingKind === "all" || t.regarding_kind === regardingKind)
    .filter((t) => {
      if (!words.length) return true;
      const hay = norm([
        t.title, t.description,
        approvalCategoryLabel(t.approval_category),
        regardingName(t, names),
        ...(t.approval_pay_staff_ids || []).map((id) => names.staffNameFor?.(id) || ""),
        names.nameFor?.(t.assigned_by), names.nameFor?.(t.approved_by),
        t.resident_id && names.residentNameFor ? names.residentNameFor(t.resident_id) : "",
      ].join(" "));
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => String(b.closed_at || b.created_at || "").localeCompare(String(a.closed_at || a.created_at || "")));
}

/** Quick-click options built from the rows themselves (only people/categories that occur). */
export function historyFilterOptions(rows, nameFor = (id) => id) {
  const uniq = (ids) => [...new Set(ids.filter(Boolean))]
    .map((id) => ({ value: id, label: nameFor(id) || "Unknown" }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const cats = [...new Set((rows || []).map((t) => t.approval_category).filter(Boolean))]
    .map((c) => ({ value: c, label: approvalCategoryLabel(c) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return {
    submitters: uniq((rows || []).map((t) => t.assigned_by)),
    approvers: uniq((rows || []).map((t) => t.approved_by)),
    categories: cats,
  };
}

/** Holiday pay statuses (approval_pay_rate_preview) in plain words. */
export const PAY_STATUS_LABELS = {
  applied: "Added to the payout",
  reversed: "Taken back (report or request no longer approved)",
  paid_needs_review: "Already paid, then changed: payroll must review",
  no_difference: "Usual rate is already this high: nothing added",
  no_usual_rate: "No usual rate on file: payroll must add it by hand",
  hourly_rate: "Paid hourly: payroll must add it by hand",
  no_company: "Home has no company: payroll must add it by hand",
  not_executive: "Not approved by an executive: nothing added",
  no_time_report: "No time report for this day yet",
  covered_by_other_request: "Already covered by another approved request",
  waiting_for_approval: "Waiting for approval",
  waiting_for_time_report: "Waiting for the time report to be approved",
  not_applied_yet: "Will be added shortly",
};

/** Validates the holiday-pay part of the request form. Returns "" when fine, else a sentence.
 *  `extra` = more workers on the same days, each `{ staff_id, rate }` (rate = their TOTAL pay for the day). */
export function dayPayFormError({ rate, dates, staffId, extra = [] }) {
  const hasRate = String(rate ?? "").trim() !== "";
  const list = (dates || []).filter(Boolean);
  const rows = (extra || []).filter((r) => r && (r.staff_id || String(r.rate ?? "").trim() !== ""));
  if (!hasRate && list.length === 0 && rows.length === 0) return "";
  if (!staffId) return "Pick the worker this pay is for.";
  const n = Number(rate);
  if (!hasRate || !(n > 0) || n > 5000) return "Enter the total pay for the day (more than $0, up to $5,000).";
  if (list.length === 0) return "Pick at least one day.";
  if (list.length > 14) return "Pick at most 14 days.";
  const seen = new Set([staffId]);
  for (const r of rows) {
    if (!r.staff_id) return "Pick a worker for each extra row, or remove the row.";
    if (seen.has(r.staff_id)) return "Each worker can be listed only once.";
    seen.add(r.staff_id);
    const x = Number(r.rate);
    if (String(r.rate ?? "").trim() === "" || !(x > 0) || x > 5000) return "Enter each worker's total pay for the day (more than $0, up to $5,000).";
  }
  if (seen.size > 25) return "At most 25 workers on one request.";
  return "";
}

/** The database fields the request form writes for "who it is about" and holiday pay. "" → NULL. */
export function regardingPayload(form = {}) {
  const kind = form.regarding_kind || null;
  const staffId = kind && kind !== "resident" ? form.regarding_staff_id || null : null;
  const userId = kind === "leadership" && !staffId ? form.regarding_user_id || null : null;
  const dates = [...new Set((form.approval_pay_dates || []).filter(Boolean))].sort();
  const hasDayPay = !!staffId && String(form.approval_day_rate ?? "").trim() !== "" && dates.length > 0;
  const extra = (form.approval_pay_extra || []).filter((r) => r && r.staff_id && r.staff_id !== staffId);
  return {
    regarding_kind: kind,
    regarding_staff_id: staffId,
    regarding_user_id: userId,
    approval_day_rate: hasDayPay ? Math.round(Number(form.approval_day_rate) * 100) / 100 : null,
    approval_pay_dates: hasDayPay ? dates : null,
    // Sent only when there are extra workers, so a create still works before the column exists.
    ...(hasDayPay && extra.length ? {
      approval_pay_staff_ids: extra.map((r) => r.staff_id),
      approval_pay_staff_rates: extra.map((r) => Math.round(Number(r.rate) * 100) / 100),
    } : {}),
  };
}

/** Extra workers of a saved request as form rows. */
export function extraPayRows(task = {}) {
  const ids = task.approval_pay_staff_ids || [];
  const rates = task.approval_pay_staff_rates || [];
  return ids.map((id, i) => ({ staff_id: id, rate: rates[i] == null ? "" : String(rates[i]) }));
}

/** Every worker on a holiday pay request with their total day pay: main worker first. */
export function payWorkers(task = {}) {
  if (!task.regarding_staff_id || task.approval_day_rate == null) return [];
  return [{ staff_id: task.regarding_staff_id, rate: Number(task.approval_day_rate) },
    ...extraPayRows(task).map((r) => ({ staff_id: r.staff_id, rate: Number(r.rate) }))];
}
