// Help Desk / support ticketing — shared constants.
// Self-contained under components/support. No cross-imports into billing,
// scheduler, or any protected module.

// Ticket categories. `value` is the DB-stored `support_ticket.category` slug;
// `label` is the user-facing text. Order here drives the select order.
export const TICKET_CATEGORIES = [
  { value: "billing_invoicing", label: "Billing & Invoicing" },
  { value: "scheduler", label: "Scheduler" },
  { value: "workforce_payroll", label: "Workforce / Payroll" },
  { value: "residents", label: "Residents" },
  { value: "placement", label: "Placement" },
  { value: "bank_reconciliation", label: "Bank Reconciliation" },
  { value: "login_access", label: "Login & Access" },
  { value: "data_correction", label: "Data Correction" },
  { value: "feature_request", label: "Feature Request" },
  { value: "other", label: "Other" },
];

export const CATEGORY_LABELS = TICKET_CATEGORIES.reduce((acc, c) => {
  acc[c.value] = c.label;
  return acc;
}, {});

export function categoryLabel(value) {
  return CATEGORY_LABELS[value] || value || "—";
}

// Priority options (matches the DB `priority` enum). Default is `normal`.
export const TICKET_PRIORITIES = [
  { value: "low", label: "Low" },
  { value: "normal", label: "Normal" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent" },
];

// Priority pill styling — mirrors the Tailwind pill convention used elsewhere
// in the app (e.g. ResidentsOnHold tier badges).
export const PRIORITY_CONFIG = {
  low: { label: "Low", className: "bg-gray-100 text-gray-700 border-gray-200" },
  normal: { label: "Normal", className: "bg-slate-100 text-slate-700 border-slate-200" },
  high: { label: "High", className: "bg-amber-100 text-amber-800 border-amber-200" },
  urgent: { label: "Urgent", className: "bg-red-100 text-red-800 border-red-200" },
};

export function priorityConfig(value) {
  return PRIORITY_CONFIG[value] || { label: value || "—", className: "bg-slate-100 text-slate-700 border-slate-200" };
}

// Status pill styling. Matches the DB `status` enum values exactly.
export const STATUS_CONFIG = {
  open: { label: "Open", className: "bg-blue-100 text-blue-800 border-blue-200" },
  in_progress: { label: "In Progress", className: "bg-indigo-100 text-indigo-800 border-indigo-200" },
  waiting_on_user: { label: "Waiting on You", className: "bg-amber-100 text-amber-800 border-amber-200" },
  escalated: { label: "Escalated", className: "bg-orange-100 text-orange-800 border-orange-200" },
  resolved: { label: "Resolved", className: "bg-emerald-100 text-emerald-800 border-emerald-200" },
  closed: { label: "Closed", className: "bg-gray-100 text-gray-600 border-gray-200" },
};

export function statusConfig(value) {
  return STATUS_CONFIG[value] || { label: value || "—", className: "bg-slate-100 text-slate-700 border-slate-200" };
}

// Perspective-aware display label. Only `waiting_on_user` is viewer-dependent —
// "Waiting on You" is ambiguous, so we phrase it from the reader's side. This is
// DISPLAY ONLY: the stored status value / enum and all logic are unchanged.
//   isAdmin    — staff/admin viewer (useSupportAdmin). Takes precedence.
//   isReporter — the viewer is the ticket's reporter (viewer.id === reporter_id).
// waiting_on_user →
//   admin (or any non-reporter fallback) → "Waiting on reporter"
//   reporter (and not admin)             → "Waiting on your reply"
// Every other status keeps its canonical statusConfig label.
export function statusLabelForViewer(value, { isAdmin = false, isReporter = false } = {}) {
  if (value === "waiting_on_user") {
    return isReporter && !isAdmin ? "Waiting on your reply" : "Waiting on reporter";
  }
  return statusConfig(value).label;
}

// Display label for a support message author. Staff and AI replies are surfaced
// to the requester under a single "Help Desk" identity — real staff names are
// never shown in the requester-facing thread. The stored author_name/author_id
// are left intact for audit; this is display-only. Requester ('user') messages
// keep their own name; system rows keep their existing label. Use this helper
// everywhere a support message author is displayed — do NOT read author_name
// directly for staff/ai messages.
export function supportAuthorDisplay(message = {}) {
  const kind = message?.author_kind;
  if (kind === "user") return message?.author_name || "You";
  if (kind === "system") return message?.author_name || "System";
  // staff, ai, and any unknown kind → one Help Desk identity (never leak names)
  return "Help Desk";
}

// Render a timestamptz in Pacific (the org's operating timezone), matching the
// app-wide normalization pattern (append Z when the string lacks an offset).
export function formatPacific(value, opts) {
  if (!value) return "—";
  const raw = String(value);
  const ts = raw.endsWith("Z") || raw.includes("+") ? raw : `${raw}Z`;
  try {
    return new Date(ts).toLocaleString("en-US", {
      timeZone: "America/Los_Angeles",
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      ...(opts || {}),
    });
  } catch {
    return raw;
  }
}
