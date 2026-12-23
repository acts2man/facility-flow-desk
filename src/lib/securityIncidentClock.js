// Security incident report clock: the screen's reading of the columns the database owns.
//
// The database (security_incident_clock_fields trigger) computes external_report_due_at from detected_at and
// external_report_window_hours, and stamps external_reported_by. This file only DISPLAYS that, and builds the save
// payload so a server-owned column is never sent back from a stale form. Nothing here sends a report anywhere:
// a person sends it and records the time.

export const DUE_SOON_HOURS = 6; // same 6 hours as security_incident_clock_sweep()

// Columns the server owns. A save never carries them.
export const SERVER_OWNED_INCIDENT_FIELDS = [
  "id", "created_by", "created_at", "updated_at", "created_date", "updated_date",
  "external_report_due_at", "external_reported_by",
];

/**
 * @returns {{ state: "not_required"|"reported"|"closed"|"on_time"|"due_soon"|"overdue", dueAt: Date|null }}
 */
export function reportClockState(incident, now = new Date()) {
  if (!incident?.external_report_required) return { state: "not_required", dueAt: null };
  const dueAt = incident.external_report_due_at ? new Date(incident.external_report_due_at) : null;
  if (incident.external_reported_at) return { state: "reported", dueAt };
  if (incident.status === "resolved" || incident.status === "closed") return { state: "closed", dueAt };
  if (!dueAt || Number.isNaN(dueAt.getTime())) return { state: "on_time", dueAt: null };
  const ms = dueAt.getTime() - now.getTime();
  if (ms <= 0) return { state: "overdue", dueAt };
  if (ms <= DUE_SOON_HOURS * 3600 * 1000) return { state: "due_soon", dueAt };
  return { state: "on_time", dueAt };
}

// <input type="datetime-local"> value (local time, no zone) <-> ISO string.
export function toLocalInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fromLocalInput(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Build what the form saves. Empty optional dates become null (so clearing one really clears it). */
export function incidentSavePayload(form) {
  const out = { ...form };
  for (const k of SERVER_OWNED_INCIDENT_FIELDS) delete out[k];
  if (!out.date_resolved) out.date_resolved = null;
  out.external_report_required = !!out.external_report_required;
  const hours = Number(out.external_report_window_hours);
  out.external_report_window_hours = Number.isFinite(hours) && hours >= 1 ? Math.round(hours) : 24;
  out.external_reported_at = out.external_reported_at ? out.external_reported_at : null;
  out.external_report_reference = out.external_report_reference || null;
  return out;
}
