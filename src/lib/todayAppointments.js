// "Appointments today" on the Administrator Overseer's My Today list. A DAY LIST, not a task: the day-before and day-after
// appointment tasks (appointment_task_sync) are unchanged. The rows come from calendar_read(today, today, [me]), which already
// lists her homes' resident appointments (resident_transportation, home by Assignment -> Bed -> Room -> Facility); nothing new is
// stored and no new database call exists for this. Pure functions, shared by the desktop and phone Today screens.
import { formatTime, minutesOf } from "@/lib/overseerCalendar";

export const APPOINTMENTS_HEADING = "Appointments today";

/** Her appointments for the day, canceled ones left out, timed ones first by time, then the ones with no time. */
export function todaysAppointments(answer, { facilityId = null } = {}) {
  const items = Array.isArray(answer?.items) ? answer.items : [];
  const today = answer?.today || null;
  return items
    .filter((it) => it && it.source === "appointment")
    .filter((it) => !today || it.date === today)
    .filter((it) => String(it.status || "").toLowerCase() !== "cancelled" && String(it.status || "").toLowerCase() !== "canceled")
    .filter((it) => !facilityId || it.home?.facility_id === facilityId)
    .sort((a, b) => {
      const ta = minutesOf(a.time); const tb = minutesOf(b.time);
      if (ta == null && tb == null) return String(a.resident_name || "").localeCompare(String(b.resident_name || ""));
      if (ta == null) return 1;
      if (tb == null) return -1;
      return ta - tb;
    });
}

export function appointmentTimeLine(it) {
  const t = formatTime(it?.time);
  return t || "Time not set";
}

export function appointmentHomeLine(it) {
  const h = it?.home;
  if (!h) return "";
  const name = String(h.home_name || "").replace(/^#\d+\s*/, "").trim();
  return h.home_number ? `Home #${h.home_number}${name ? ` ${name}` : ""}` : name;
}

/** "Dr. Lee - Checkup", whichever of the two are filled in. */
export function appointmentWhatLine(it) {
  return [it?.destination, it?.purpose].map((s) => String(s || "").trim()).filter(Boolean).join(" - ");
}

export function appointmentStatusLabel(it) {
  const s = String(it?.status || "").toLowerCase();
  if (s === "completed") return "Completed";
  return "";
}
