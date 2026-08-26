// Shared task display vocabulary — the SINGLE source of truth for how a task's
// status and priority are labelled and coloured. Used by the Tasks page and by
// the resident-detail Tasks tab so the two can never drift (a task that reads
// "Sent back" on /tasks must never read "rework" on /residents/:id).

export const PRIORITY_BADGE = {
  low: "bg-slate-100 text-slate-600",
  normal: "bg-blue-100 text-blue-700",
  high: "bg-red-100 text-red-700",
};

export const STATUS_BADGE = {
  pending: "bg-amber-100 text-amber-700",
  submitted: "bg-indigo-100 text-indigo-700",
  approved: "bg-emerald-100 text-emerald-700",
  rework: "bg-red-100 text-red-700",
  cancelled: "bg-slate-100 text-slate-500",
};

export const STATUS_LABEL = {
  pending: "Open",
  submitted: "In review",
  approved: "Done",
  rework: "Sent back",
  cancelled: "Cancelled",
};

// Resident display name, matching the convention used across the resident pages.
export const residentDisplayName = (r) =>
  `${r?.first_name || ""} ${r?.last_name || ""}`.trim() || "Unknown resident";
