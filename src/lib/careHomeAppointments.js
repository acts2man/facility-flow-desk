// Care-home Appointments tab and the Daily Operations "today" list: rides / appointments from
// `resident_transportation` (the resident Transportation tab writes them) for the residents placed in this home
// (Assignment -> Bed -> Room -> Facility, worked out by the care-home page). Row security decides what a login sees.
// Before 2026-12-15 the tab read the retired ComplianceTask table and always showed nothing.
import { base44 } from "@/api/base44Client";

export async function loadHomeAppointments(residentIds) {
  if (!residentIds?.length) return [];
  return base44.entities.ResidentTransportation.filter(
    { resident_id: { $in: residentIds } }, "-appointment_date", 500,
  );
}

export function apptDate(a) {
  return a?.appointment_date ? String(a.appointment_date).slice(0, 10) : null;
}

export function isUpcoming(a, today) {
  const d = apptDate(a);
  return a?.status !== "cancelled" && a?.status !== "completed" && !!d && d >= today;
}

// Past date, never marked completed or cancelled: someone needs to record how it went.
export function needsOutcome(a, today) {
  const d = apptDate(a);
  return a?.status !== "cancelled" && a?.status !== "completed" && !!d && d < today;
}

export function appointmentTitle(a) {
  return (a?.purpose && String(a.purpose).trim())
    || (a?.destination && String(a.destination).trim())
    || "Appointment";
}

export function filterAppointments(list, filter, today) {
  return (list || []).filter((a) => {
    if (filter === "upcoming") return isUpcoming(a, today);
    if (filter === "needs_outcome") return needsOutcome(a, today);
    if (filter === "completed") return a?.status === "completed";
    if (filter === "cancelled") return a?.status === "cancelled";
    return true;
  });
}

// Upcoming soonest first; everything else newest first.
export function sortAppointments(list, filter) {
  const asc = filter === "upcoming";
  return [...(list || [])].sort((x, y) => {
    const a = `${apptDate(x) || ""} ${x?.appointment_time || ""}`;
    const b = `${apptDate(y) || ""} ${y?.appointment_time || ""}`;
    return asc ? a.localeCompare(b) : b.localeCompare(a);
  });
}

// Residents actually placed in this home today: an active assignment on one of its beds.
export function residentsInHome(residents, assignments, facilityBedIds) {
  if (!facilityBedIds) return [];
  const placed = new Set(
    (assignments || []).filter((a) => a.status === "active" && facilityBedIds.has(a.bed_id)).map((a) => a.resident_id),
  );
  return (residents || []).filter((r) => placed.has(r.id));
}
