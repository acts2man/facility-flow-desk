// Runs a CONFIRMED Ask AI resident appointment as the signed-in person. It builds the same row the PCP & Transportation tab
// builds for an "our driver" or "family" ride (same helpers, same checks), then saves it through the same entity call.
// Charging the resident is never done here: the card only ever carries "Charge the resident: No".
import { base44 } from "@/api/base44Client";
import { EMPTY_RIDE_FORM, rideFormError, buildRidePayload } from "@/lib/transportRides";
import { TRANSPORT_TYPE_FAMILY, TRANSPORT_TYPE_PRIVATE } from "@/lib/transportationType";

export function buildAppointmentRow(residentId, form, driver) {
  const f = { ...EMPTY_RIDE_FORM, ...form };
  if (f.charge_resident !== "no") throw new Error("Charging the resident is not done from chat. Use the PCP & Transportation tab.");
  const isFamily = f.transport_type === TRANSPORT_TYPE_FAMILY;
  if (!isFamily && f.transport_type !== TRANSPORT_TYPE_PRIVATE) throw new Error("I can only add rides with our driver or by family.");
  if (!f.appointment_date) throw new Error("Appointment date is required.");
  const err = rideFormError(f, driver, null);
  if (err) throw new Error(err);
  const ride = buildRidePayload(f, driver, null);
  return {
    resident_id: residentId,
    transport_type: isFamily ? TRANSPORT_TYPE_FAMILY : TRANSPORT_TYPE_PRIVATE,
    private_company: null,
    private_company_other: null,
    appointment_date: f.appointment_date,
    appointment_time: f.appointment_time || null,
    destination: f.destination?.trim() || null,
    purpose: f.purpose?.trim() || null,
    pcp_appointment_note: f.appointment_category === "other" ? null : (f.pcp_appointment_note?.trim() || null),
    status: f.status || "scheduled",
    notes: f.notes?.trim() || null,
    ...ride,
    ambulatory_status: null,
    transport_mode: null,
    eligibility_checked: false,
    overseer_notified: false,
    overseer_notified_at: null,
    prescheduled_6_days: false,
    scheduled_on: null,
    pcs_required: false,
  };
}

/** Saves the appointment. Returns the new row. Throws a plain sentence on any refusal (the database decides who may). */
export async function runAppointmentAdd(args) {
  const form = args?.form || {};
  let driver = null;
  if (form.driver_id) {
    const drivers = await base44.entities.TransportDriver.list("sort_order");
    driver = (drivers || []).find((d) => d.id === form.driver_id) || null;
    if (!driver) throw new Error("I could not load that driver.");
  }
  const row = buildAppointmentRow(args?.resident_id, form, driver);
  return await base44.entities.ResidentTransportation.create(row);
}
