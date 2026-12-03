// Rules for the overseer's PCP & Transportation tab: which appointments she may edit and exactly which columns
// a save writes. Mirrors the MotiveCare branch of TransportationTab.saveMutation, minus every ride / driver / payer /
// rate / PCS-file field. Pure, so a test can pin the payload.
import { format, addDays } from "date-fns";
import { isPrivateAppointment } from "@/lib/transportationType";

export const APPT_FLOOR_DAYS = 6; // MotiveCare minimum notice, same as TransportationTab

export const TRANSPORT_MODES = [
  { value: "ambulatory", label: "Ambulatory (no PCS)" },
  { value: "wheelchair_van", label: "Wheelchair van" },
  { value: "gurney_litter_van", label: "Gurney / litter van" },
  { value: "ambulance_bls", label: "Ambulance - BLS" },
  { value: "ambulance_als", label: "Ambulance - ALS" },
  { value: "ambulance_sct", label: "Ambulance - SCT" },
  { value: "air_transport", label: "Air transport" },
];

export const STATUS_OPTIONS = [
  { value: "scheduled", label: "Scheduled" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
];

export const PCS_STEPS = [
  ["eligibility_checked", "Eligibility checked"],
  ["pcs_form_filled", "PCS form filled"],
  ["pcs_sent_to_pcp", "Sent to PCP"],
  ["pcs_audited", "Audited"],
  ["pcs_submitted", "Submitted"],
  ["pcs_called_24h", "24h confirmation call"],
  ["pcs_processed", "Processed"],
];

export const EMPTY_APPT_FORM = {
  appointment_date: "", appointment_time: "", destination: "", purpose: "",
  ambulatory_status: "ambulatory", transport_mode: "ambulatory", status: "scheduled", notes: "",
  eligibility_checked: false, pcs_form_filled: false, pcs_sent_to_pcp: false, pcs_audited: false,
  pcs_submitted: false, pcs_called_24h: false, pcs_processed: false,
};

/** Only plain MotiveCare appointments: a private-company or driver ride is edited with the driver / payer form, which is hidden. */
export function overseerCanEditAppointment(appt) {
  return !!appt && !isPrivateAppointment(appt) && !appt.driver_id;
}

export function formFromAppointment(a) {
  const f = { ...EMPTY_APPT_FORM };
  for (const k of ["appointment_date", "appointment_time", "destination", "purpose", "notes"]) f[k] = a?.[k] || "";
  f.ambulatory_status = a?.ambulatory_status || "ambulatory";
  f.transport_mode = a?.transport_mode || "ambulatory";
  f.status = a?.status || "scheduled";
  for (const [k] of PCS_STEPS) f[k] = !!a?.[k];
  return f;
}

/**
 * The columns one save writes. Throws the same sentences the existing tab shows. Never contains a ride, driver,
 * payer, rate, total, payout or file column.
 */
export function buildOverseerAppointmentPayload(form, editing, residentId, now = new Date()) {
  if (editing && !overseerCanEditAppointment(editing)) throw new Error("This ride cannot be edited here.");
  if (!form.appointment_date) throw new Error("Appointment date is required.");
  const dateChanged = !editing || form.appointment_date !== editing.appointment_date;
  const floor = format(addDays(now, APPT_FLOOR_DAYS), "yyyy-MM-dd");
  if (dateChanged && form.appointment_date < floor) {
    throw new Error(`Appointment must be at least ${APPT_FLOOR_DAYS} days out (MotiveCare minimum). Earliest: ${floor}.`);
  }
  if (form.ambulatory_status === "non_ambulatory" && (form.transport_mode === "ambulatory" || !form.transport_mode)) {
    throw new Error("Non-ambulatory appointments require a specific transport mode (wheelchair, gurney, ambulance, or air).");
  }
  const nonAmb = form.ambulatory_status === "non_ambulatory";
  const payload = {
    resident_id: residentId,
    appointment_date: form.appointment_date,
    appointment_time: form.appointment_time || undefined,
    destination: form.destination || undefined,
    purpose: form.purpose || undefined,
    ambulatory_status: form.ambulatory_status,
    transport_mode: form.transport_mode,
    status: form.status,
    notes: form.notes || undefined,
    pcs_required: nonAmb,
  };
  // PCS step switches are written only for a non-ambulatory appointment (the only kind that shows them).
  if (nonAmb) for (const [k] of PCS_STEPS) payload[k] = !!form[k];
  return payload;
}
