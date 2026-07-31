// Pre-scheduling helpers for resident_transportation.
//
// Broker (MotiveCare) rides must be booked at least PRESCHEDULE_MIN_DAYS ahead.
// The database stores the two inputs — `scheduled_on` (the date the ride was
// booked with the broker) and `appointment_date` — plus a GENERATED column
// `days_notice` = appointment_date - scheduled_on. That column is READ ONLY:
// never put it in an insert/update payload or Postgres rejects the write.
//
// daysNotice() below reproduces the generated column on the client so the form
// can show the number before the row is saved. Both dates are parsed at UTC
// midnight, so the subtraction is exact whole days and matches Postgres — no
// local-timezone drift (see the timezone rule in CLAUDE.md).

export const PRESCHEDULE_MIN_DAYS = 6;

/**
 * Whole days between a booking date and the appointment date.
 *
 * @param {string} scheduledOn      'YYYY-MM-DD' — date booked with the broker
 * @param {string} appointmentDate  'YYYY-MM-DD'
 * @returns {number|null} days of notice, or null when either date is missing
 *                        or unparseable. May be negative if the ride was
 *                        booked after the appointment date.
 */
export function daysNotice(scheduledOn, appointmentDate) {
  if (!scheduledOn || !appointmentDate) return null;
  const booked = Date.parse(`${scheduledOn}T00:00:00Z`);
  const appt = Date.parse(`${appointmentDate}T00:00:00Z`);
  if (Number.isNaN(booked) || Number.isNaN(appt)) return null;
  return Math.round((appt - booked) / 86400000);
}

/**
 * Days of notice for a saved appointment record. Prefers the database's
 * generated `days_notice`; falls back to computing it from the two dates so
 * rows read before the column existed (or through a projection that omits it)
 * still render.
 */
export function apptDaysNotice(appt) {
  if (!appt) return null;
  if (typeof appt.days_notice === "number") return appt.days_notice;
  return daysNotice(appt.scheduled_on, appt.appointment_date);
}
