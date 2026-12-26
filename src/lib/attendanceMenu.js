// Attendance menu logic shared by the Scheduling board chip menu and the cell
// dialog's Attendance box. Pure functions only: no React, no database.
//
// The WRITE itself is not here. Both surfaces call setCellAck (schedulingData.js)
// with the payloads built below, so an attendance change from a chip and one from
// the dialog write the same columns.

import { isCancelledShift } from "@/lib/shiftStatus";

// Postgres `time` comes back "HH:MM:SS"; <input type=time> wants "HH:MM".
export const toTimeInput = (v) => (v ? String(v).slice(0, 5) : "");
export const fromTimeInput = (v) => (v && String(v).trim() ? String(v).trim() : null);

// Current attendance state of a shift, as a small badge. This is the one
// definition: CellActionsDialog imports it, and the chip label below is derived
// from it, so the two surfaces cannot disagree.
export function ackBadge(row) {
  if (row.exception_type === "no_call_no_show")
    return { cls: "bg-red-600 text-white", label: "No-call-no-show (office)" };
  switch (row.ack_status) {
    case "confirmed":
      return { cls: "bg-emerald-100 text-emerald-800", label: "Confirmed" };
    case "late":
      return {
        cls: "bg-yellow-100 text-yellow-800",
        label: `Late${row.expected_arrival ? ` — expected ${toTimeInput(row.expected_arrival)}` : ""}`,
      };
    case "absent":
      return { cls: "bg-amber-100 text-amber-800", label: `Absent${row.absence_reason ? ` — ${row.absence_reason}` : ""}` };
    default:
      return { cls: "bg-slate-100 text-slate-600", label: "No response yet" };
  }
}

// True when the shift carries any recorded attendance state.
export const hasAttendanceState = (row) =>
  !!(row && (row.ack_status || row.exception_type === "no_call_no_show"));

// Compact chip badge for the board: { cls, text, title } or null when there is no
// state to show ("No response yet" is the absence of a badge, not a badge). cls and
// title come from ackBadge(); only the visible text is shortened.
export function ackChipBadge(row) {
  if (!hasAttendanceState(row)) return null;
  const full = ackBadge(row);
  let text;
  if (row.exception_type === "no_call_no_show") text = "NCNS";
  else if (row.ack_status === "late") text = row.expected_arrival ? `Late ${toTimeInput(row.expected_arrival)}` : "Late";
  else if (row.ack_status === "absent") text = "Absent";
  else text = "Confirmed";
  return { cls: full.cls, text, title: `Attendance: ${full.label}` };
}

// WHO sees the control. Same rule AttendancePanel uses today, applied to the same
// inputs: an assigned caregiver, the viewer can manage the schedule, the shift is
// not locked (unless the viewer is an admin) and not cancelled.
export function attendanceEditable(row, caps) {
  if (!row || !row.staff_id) return false;
  if (isCancelledShift(row)) return false;
  const lockedOut = !!row.locked && !caps?.isAdmin;
  return !!caps?.canManage && !lockedOut;
}

// Menu entries for a shift, in order. "Clear" appears only when there is a state
// to clear, as in the dialog.
export function attendanceMenuItems(row) {
  const items = [
    { key: "confirmed", label: "Confirmed" },
    { key: "late", label: "Late…" },
    { key: "absent", label: "Absent…" },
    { key: "no_show", label: "No-call-no-show…" },
  ];
  if (hasAttendanceState(row)) items.push({ key: "clear", label: "Clear" });
  return items;
}

// Which choices write immediately and which first ask for input.
export const needsInput = (key) => key === "late" || key === "absent" || key === "no_show";

// Build the setCellAck payload + success toast for a choice. Same payloads and
// messages as the dialog's AttendancePanel. Validation mirrors its disabled
// Save buttons: Late needs an expected arrival, Absent needs a reason, a
// no-call-no-show note is optional.
export function buildAttendanceWrite(key, { arrival = "", reason = "" } = {}) {
  switch (key) {
    case "confirmed":
      return { ok: true, payload: { ack_status: "confirmed" }, message: "Marked confirmed" };
    case "late":
      if (!fromTimeInput(arrival)) return { ok: false, error: "Enter the time the caregiver expects to arrive." };
      return {
        ok: true,
        payload: { ack_status: "late", expected_arrival: fromTimeInput(arrival) },
        message: "Marked late",
      };
    case "absent":
      if (!String(reason).trim()) return { ok: false, error: "Enter the reason for the absence." };
      return { ok: true, payload: { ack_status: "absent", absence_reason: reason }, message: "Marked absent" };
    case "no_show":
      return {
        ok: true,
        payload: { ack_status: "no_show", absence_reason: reason },
        message: "Marked no-call-no-show",
      };
    case "clear":
      return { ok: true, payload: { ack_status: null }, message: "Attendance cleared" };
    default:
      return { ok: false, error: "Unknown attendance choice." };
  }
}

// "Tue, Nov 17, 2026" from a service_date ISO ("2026-11-17"). Parsed at local
// noon so no timezone can move the day.
export function fmtServiceDate(iso) {
  if (!iso) return "";
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
  if (isNaN(d)) return String(iso);
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

// Confirmation wording for a no-call-no-show, which is a disciplinary record.
export function noShowConfirmation({ name, dateLabel }) {
  const who = name || "this caregiver";
  const when = dateLabel ? ` on ${dateLabel}` : "";
  return `This records a no-call-no-show for ${who}${when}. It is a disciplinary record and raises a critical alert to the home director.`;
}
