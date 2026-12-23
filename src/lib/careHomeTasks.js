// Care-home Checklist and To-Do tabs: the home's real tasks.
//
// Before 2026-12-15 both tabs read `ComplianceTask` filtered by `care_home_id`,
// a Base44 table that no longer exists, so they always showed nothing and the
// photo button wrote nowhere. They now read the live `task` table by the home's
// `facility_id` (row security decides which rows a login sees) and a photo is
// added to `task.attachments`. Adding a photo NEVER closes the task: a task is
// finished on its own page (/tasks?task=<id>), where its review rules apply.

export const OPEN_STATUSES = ["pending", "in_progress", "submitted", "rework"];
export const DONE_STATUSES = ["approved", "completed"];

// The photo path the storage rule `care_home_task_photo_can_add()` accepts:
// care-home/<task uuid>/<10-16 digits>-0.<image extension>.
export const PHOTO_EXTENSIONS = [
  "jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp", "avif", "tif", "tiff",
];

const KIND_LABELS = {
  mar_check_item: "MAR check",
  walkthrough_makeup: "Walkthrough make-up",
  past_due_timesheets: "Past-due time reports",
  birthday_heads_up: "Birthdays",
  appointment_get_ready: "Appointments",
  appointment_record_outcome: "Appointments",
  approval_request: "Approval requests",
  error_found: "Error found",
};

export function isOpen(task) {
  return OPEN_STATUSES.includes(task?.status);
}

export function isDone(task) {
  return DONE_STATUSES.includes(task?.status);
}

export function isCancelled(task) {
  return task?.status === "cancelled";
}

export function isLate(task, today) {
  return isOpen(task) && !!task?.due_date && String(task.due_date).slice(0, 10) < today;
}

function humanize(s) {
  const t = String(s || "").replace(/[_-]+/g, " ").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
}

export function kindLabel(task) {
  const type = task?.task_type;
  if (!type || type === "task") return "General";
  // Only walkthrough tasks that went to Maintenance are repairs; the rest (resident files such as LIC 602, caregiver lists,
  // posters) are the overseer's own follow-ups.
  if (type === "walkthrough_item") return task._is_repair ? "Walkthrough repairs" : "Walkthrough follow-ups";
  if (type === "maintenance_request") return "Maintenance requests";
  return KIND_LABELS[type] || humanize(type);
}

export function taskLabel(task) {
  return (task?.title && String(task.title).trim()) || kindLabel(task);
}

export function statusLabel(task) {
  switch (task?.status) {
    case "pending": return "Pending";
    case "in_progress": return "In progress";
    case "submitted": return "Waiting for review";
    case "rework": return "Needs rework";
    case "approved":
    case "completed": return "Done";
    case "cancelled": return "Cancelled";
    default: return humanize(task?.status) || "Pending";
  }
}

// Cancelled tasks are never shown on these tabs.
export function visibleTasks(tasks) {
  return (tasks || []).filter((t) => !isCancelled(t));
}

export function filterTasks(tasks, filter, today) {
  return visibleTasks(tasks).filter((t) => {
    if (filter === "open") return isOpen(t);
    if (filter === "late") return isLate(t, today);
    if (filter === "done") return isDone(t);
    return true;
  });
}

export function countTasks(tasks, today) {
  const v = visibleTasks(tasks);
  return {
    total: v.length,
    open: v.filter(isOpen).length,
    late: v.filter((t) => isLate(t, today)).length,
    done: v.filter(isDone).length,
  };
}

// Oldest due date first; tasks with no due date last.
export function sortByDue(tasks) {
  return [...(tasks || [])].sort((a, b) => {
    const ad = a?.due_date || "9999-12-31";
    const bd = b?.due_date || "9999-12-31";
    return ad < bd ? -1 : ad > bd ? 1 : 0;
  });
}

export function groupByKind(tasks) {
  const groups = {};
  for (const t of tasks || []) {
    const k = kindLabel(t);
    (groups[k] ||= []).push(t);
  }
  return Object.entries(groups).sort(([a], [b]) => a.localeCompare(b));
}

export function attachmentList(task) {
  const a = task?.attachments;
  if (Array.isArray(a)) return a.filter((x) => typeof x === "string" && x);
  return [];
}

export function photoExtension(file) {
  const fromName = String(file?.name || "").split(".").pop().toLowerCase();
  if (PHOTO_EXTENSIONS.includes(fromName)) return fromName;
  const fromType = String(file?.type || "").split("/").pop().toLowerCase();
  if (fromType === "jpeg") return "jpg";
  if (PHOTO_EXTENSIONS.includes(fromType)) return fromType;
  return null;
}

// Returns the storage path, or null when the file is not a photo the rule accepts.
export function photoPath(taskId, file, now = Date.now()) {
  const ext = photoExtension(file);
  if (!taskId || !ext) return null;
  return `care-home/${taskId}/${now}-0.${ext}`;
}

export function taskLink(task) {
  return `/tasks?task=${task.id}`;
}
