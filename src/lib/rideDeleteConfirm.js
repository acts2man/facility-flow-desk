// Words for the "Delete this ride?" confirm on the Transportation tab. Pure, so a test can pin them.
//
// The confirm exists so one stray tap on the trash icon cannot remove a ride. It names the resident, the date and the time, so
// the person can see WHICH ride they are about to delete. It adds no permission rule and removes none: whoever could delete before
// still can (the database decides; see resident_transportation's delete policies).
import { format } from "date-fns";

export const RIDE_DELETE_TITLE = "Delete this ride?";
export const RIDE_DELETE_CONFIRM_LABEL = "Delete ride";
export const RIDE_DELETE_KEEP_LABEL = "Keep ride";

// "10:00" / "10:00:00" -> "10:00 AM". Anything else is shown as typed; blank -> "no time set".
export function rideTimeLabel(raw) {
  const t = typeof raw === "string" ? raw.trim() : "";
  if (!t) return "no time set";
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(t);
  if (!m) return t;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return t;
  // Only the clock face is formatted; the anchor date is irrelevant.
  const d = new Date(2000, 0, 1, h, min, 0);
  return format(d, "h:mm a");
}

// "2026-12-24" -> "Thu, Dec 24, 2026". A date-only string is read as a calendar date (noon), never through a UTC slice.
export function rideDateLabel(raw) {
  const t = typeof raw === "string" ? raw.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}/.test(t)) return "no date set";
  const d = new Date(t.slice(0, 10) + "T12:00:00");
  if (Number.isNaN(d.getTime())) return "no date set";
  return format(d, "EEE, MMM d, yyyy");
}

export function rideResidentName(resident) {
  const name = `${resident?.first_name || ""} ${resident?.last_name || ""}`.trim();
  return name || "this resident";
}

// Everything the dialog shows, from the ride and the resident the tab already holds.
export function rideDeleteDetails(ride, resident) {
  return {
    title: RIDE_DELETE_TITLE,
    residentName: rideResidentName(resident),
    dateLabel: rideDateLabel(ride?.appointment_date),
    timeLabel: rideTimeLabel(ride?.appointment_time),
    // A backbilled ride has a charge on the resident's PNI account that the database removes with the ride.
    hasCharge: Boolean(ride?.pni_transaction_id),
  };
}
