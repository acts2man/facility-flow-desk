// Status definitions for InsuranceWorkflow.

export const SETUP_STATUSES = [
  { value: "setup_not_started", label: "Setup — Not Started", terminal: false },
  { value: "mc382_pending_signature", label: "MC 382 Pending Signature" },
  { value: "mc382_signed_awaiting_submission", label: "MC 382 Signed — Awaiting Submission" },
  { value: "mc382_submitted", label: "MC 382 Submitted" },
  { value: "call_placed_awaiting_callback", label: "Awaiting Callback" },
  { value: "awaiting_ssn_from_resident", label: "Awaiting SSN from Resident" },
  { value: "ssn_submitted_awaiting_case_number", label: "SSN Submitted — Awaiting Case Number" },
  { value: "case_number_received", label: "Case Number Received" },
  { value: "documents_requested", label: "Documents Requested" },
  { value: "documents_submitted_awaiting_approval", label: "Documents Submitted — Awaiting Approval" },
  { value: "county_transfer_pending", label: "County Transfer Pending" },
  { value: "other", label: "Other" },
  { value: "active", label: "Active", terminal: true },
];

export const RENEWAL_STATUSES = [
  { value: "renewal_not_started", label: "Renewal — Not Started" },
  { value: "call_placed_awaiting_callback", label: "Call Placed — Awaiting Callback" },
  { value: "callback_received", label: "Callback Received" },
  { value: "documents_requested", label: "Documents Requested" },
  { value: "documents_submitted_awaiting_approval", label: "Documents Submitted — Awaiting Approval" },
  { value: "county_transfer_pending", label: "County Transfer Pending" },
  { value: "other", label: "Other" },
  { value: "renewed", label: "Renewed", terminal: true },
];

export const STATUS_LABEL_MAP = Object.fromEntries(
  [...SETUP_STATUSES, ...RENEWAL_STATUSES].map(s => [s.value, s.label])
);

export const TERMINAL_STATUSES = new Set(["active", "renewed"]);

export const ACTIVITY_TYPE_META = {
  call_placed:           { label: "Logged Call",           icon: "📞" },
  voicemail_left:        { label: "Left Voicemail",        icon: "📨" },
  callback_received:     { label: "Callback Received",     icon: "🔁" },
  mc382_submitted:       { label: "MC 382 Submitted",      icon: "📄" },
  documents_submitted:   { label: "Documents Submitted",   icon: "📎" },
  case_number_received:  { label: "Case Number Received",  icon: "🔢" },
  status_change:         { label: "Status Changed",        icon: "🔄" },
  custom_note:           { label: "Note",                  icon: "📝" },
  reassignment:          { label: "Reassigned",            icon: "👤" },
};

export function statusLabel(status, customNote) {
  if (status === "other" && customNote) return `Other — ${customNote}`;
  return STATUS_LABEL_MAP[status] || status;
}

// Add `n` business days (skip Sat/Sun) to a Date and return YYYY-MM-DD.
export function addBusinessDays(start, n) {
  const d = new Date(start);
  d.setHours(12, 0, 0, 0);
  let added = 0;
  while (added < n) {
    d.setDate(d.getDate() + 1);
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6) added++;
  }
  // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
  return d.toISOString().slice(0, 10);
}

export function defaultFollowUpDate(activityType) {
  // voicemail_left → +1 business day; everything else (call_placed, etc.) → +2.
  const days = activityType === "voicemail_left" ? 1 : 2;
  return addBusinessDays(new Date(), days);
}

export function formatPhoneNumber(raw) {
  if (!raw) return "";
  const digits = String(raw).replace(/\D/g, "").slice(0, 10);
  if (digits.length < 4) return digits;
  if (digits.length < 7) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

export function relativeDays(isoDate) {
  if (!isoDate) return "—";
  const ms = Date.now() - new Date(isoDate).getTime();
  const d = Math.floor(ms / 86400000);
  if (d <= 0) {
    const h = Math.floor(ms / 3600000);
    if (h <= 0) return "just now";
    return `${h}h ago`;
  }
  if (d === 1) return "1 day ago";
  return `${d} days ago`;
}
