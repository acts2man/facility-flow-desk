// Ride helpers for the PCP & Transportation tab (resident_transportation rows).
//
// A "ride" is any resident_transportation row. Its category is Medical or
// Other (Dental / DMV / Social Security Office / written-in). Either category
// can use MotiveCare (transport_type 'motivecare') or one of our drivers
// (transport_type 'private').
//
// The DATABASE owns pricing, the paying LLC and the driver's vendor (trigger
// transport_ride_before_write, migration 20261013171758). The form only sends
// the inputs; buildRidePayload() below never sends calculated_total,
// vendor_id or rate_snapshot.

import { TRANSPORT_TYPE_MOTIVECARE, TRANSPORT_TYPE_PRIVATE, transportType, privateCompanyName } from "@/lib/transportationType";

export const CATEGORY_MEDICAL = "medical";
export const CATEGORY_OTHER = "other";

export const OTHER_SUBTYPES = [
  { value: "dental",          label: "Dental" },
  { value: "dmv",             label: "DMV" },
  { value: "social_security", label: "Social Security Office" },
  { value: "other",           label: "Other" },
];
const OTHER_SUBTYPE_LABEL = Object.fromEntries(OTHER_SUBTYPES.map(s => [s.value, s.label]));

/** Saved category. Rows written before the column existed are medical. */
export function rideCategory(ride) {
  return ride?.appointment_category === CATEGORY_OTHER ? CATEGORY_OTHER : CATEGORY_MEDICAL;
}

/** "Medical", "Dental", "DMV", "Social Security Office", or the written-in text. */
export function rideCategoryLabel(ride) {
  if (rideCategory(ride) === CATEGORY_MEDICAL) return "Medical";
  if (ride?.other_subtype === "other") return (ride?.other_subtype_text || "").trim() || "Other";
  return OTHER_SUBTYPE_LABEL[ride?.other_subtype] || "Other";
}

/**
 * Driver name for display: the written-in name for an "Other" driver, the
 * driver's display name otherwise, the legacy private-company label for rows
 * saved before drivers existed, or "" when there is no driver (MotiveCare).
 */
export function rideDriverName(ride, driversById = {}) {
  const d = ride?.driver_id ? driversById[ride.driver_id] : null;
  if (d) return d.is_write_in ? (ride?.driver_other_name || "").trim() || "Other" : d.display_name;
  return privateCompanyName(ride);
}

export function driverRateSummary(driver) {
  if (!driver) return "";
  if (driver.is_write_in) return "Write in the agreed amount for this ride.";
  const usd = (n) => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
  const parts = [`${usd(driver.base_rate)} per ride`];
  if (driver.included_miles != null) parts.push(`includes up to ${Number(driver.included_miles)} miles from home`);
  if (driver.wheelchair_addon != null) parts.push(`+${usd(driver.wheelchair_addon)} wheelchair`);
  return parts.join(" · ");
}

export function overtimeSummary(driver) {
  if (!driver) return "";
  const hrs = Number(driver.included_hours ?? 4);
  const rate = Number(driver.extra_half_hour_rate ?? 25);
  return `Includes up to ${hrs} hours; $${rate} per started half hour after that.`;
}

// "Who drove?" for a written-in driver. The resident is charged the ride total
// in every case; what differs is what WE pay the driver (driver_pay_amount).
export const DRIVER_PAY_OUTSIDE = "outside";   // outside company/driver: we pay their rate (driver pay = NULL = the ride total)
export const DRIVER_PAY_OVERSEER = "overseer"; // our overseer/staff: we pay a typed amount
export const DRIVER_PAY_INHOUSE = "inhouse";   // family / in-house, no extra pay: driver pay 0

/** Driver pay to store: null = same as the ride total; a number (0 = no pay) otherwise. */
export function driverPayAmountFor(form, driver) {
  if (!driver?.is_write_in) return null;
  if (form.driver_pay_mode === DRIVER_PAY_INHOUSE) return 0;
  if (form.driver_pay_mode === DRIVER_PAY_OVERSEER) return money(form.driver_pay_amount);
  return null;
}

/** Form mode for a saved ride. */
export function driverPayModeFromRecord(ride) {
  if (ride?.driver_pay_amount == null) return DRIVER_PAY_OUTSIDE;
  return Number(ride.driver_pay_amount) === 0 ? DRIVER_PAY_INHOUSE : DRIVER_PAY_OVERSEER;
}

/** Whether this form state is a ride with one of our drivers. */
export function usesDriver(form) {
  return transportType(form) === TRANSPORT_TYPE_PRIVATE;
}

const blank = (v) => v === null || v === undefined || String(v).trim() === "";
const money = (v) => (blank(v) ? null : Math.round(Number(v) * 100) / 100);

/**
 * Validate the driver/category part of the form. Returns an error message or
 * null. The database enforces the same rules; this just says it first.
 */
export function rideFormError(form, driver) {
  if (!form?.appointment_category) return "Choose Medical or Other.";
  if (form.appointment_category === CATEGORY_OTHER) {
    if (!form.other_subtype) return "Choose the kind of appointment (Dental, DMV, Social Security Office or Other).";
    if (form.other_subtype === "other" && blank(form.other_subtype_text)) return "Write in what the appointment is for.";
  }
  if (!usesDriver(form)) return null;
  if (!form.driver_id || !driver) return "Choose the driver.";
  if (driver.is_write_in) {
    if (blank(form.driver_other_name)) return "Write in the driver's name.";
    if (blank(form.driver_other_rate) || !(Number(form.driver_other_rate) >= 0)) return "Enter the amount agreed with the driver.";
  }
  if (driver.is_write_in && form.driver_pay_mode === DRIVER_PAY_OVERSEER
      && (blank(form.driver_pay_amount) || !(Number(form.driver_pay_amount) >= 0))) {
    return "Enter what we pay this person for the ride.";
  }
  if (!blank(form.total_hours) && !(Number(form.total_hours) >= 0)) return "Total hours must be 0 or more.";
  if (form.extra_mileage && (blank(form.extra_mileage_amount) || !(Number(form.extra_mileage_amount) >= 0))) {
    return "Enter the extra mileage amount agreed with the driver.";
  }
  if (form.override_on && (blank(form.override_total) || !(Number(form.override_total) >= 0))) {
    return "Enter the override total, or untick Override.";
  }
  return null;
}

/**
 * The ride columns to write for this form. Merged into the tab's existing
 * MotiveCare / private payload. A MotiveCare ride clears every driver
 * field; a driver ride clears none of the MotiveCare logic (that payload is
 * built by the tab).
 *
 * llc_id is sent as null when the appointment date changed on an unpaid ride,
 * so the database re-derives the paying LLC from the placement on the new date.
 */
export function buildRidePayload(form, driver, editing = null) {
  const category = form.appointment_category === CATEGORY_OTHER ? CATEGORY_OTHER : CATEGORY_MEDICAL;
  const payload = {
    // Destination snapshot (name stays in the existing `destination` column,
    // written by the tab): copied at save time so a later PCP / dentist change
    // never rewrites where this ride went.
    destination_address: blank(form.destination_address) ? null : String(form.destination_address).trim(),
    destination_phone: blank(form.destination_phone) ? null : String(form.destination_phone).trim(),
    appointment_category: category,
    other_subtype: category === CATEGORY_OTHER ? form.other_subtype : null,
    other_subtype_text: category === CATEGORY_OTHER && form.other_subtype === "other"
      ? form.other_subtype_text.trim() : null,
  };

  if (!usesDriver(form)) {
    Object.assign(payload, {
      driver_id: null, driver_other_name: null, driver_other_rate: null,
      extra_mileage: false, extra_mileage_amount: null, total_hours: null,
      wheelchair: false, override_total: null, driver_pay_amount: null,
    });
  } else {
    Object.assign(payload, {
      driver_id: form.driver_id,
      driver_other_name: driver?.is_write_in ? form.driver_other_name.trim() : null,
      driver_other_rate: driver?.is_write_in ? money(form.driver_other_rate) : null,
      extra_mileage: !!form.extra_mileage,
      extra_mileage_amount: form.extra_mileage ? money(form.extra_mileage_amount) : null,
      total_hours: blank(form.total_hours) ? null : Number(form.total_hours),
      wheelchair: driver?.wheelchair_addon != null ? !!form.wheelchair : false,
      override_total: form.override_on ? money(form.override_total) : null,
      driver_pay_amount: driverPayAmountFor(form, driver),
    });
  }

  // Send driver_pay_amount only when it says something (a set pay, or clearing one
  // that was set), so an ordinary ride save never depends on the column existing.
  if (payload.driver_pay_amount == null && editing?.driver_pay_amount == null) {
    delete payload.driver_pay_amount;
  }

  const dateChanged = editing && form.appointment_date !== editing.appointment_date;
  if (dateChanged && !editing.contractor_payment_id) payload.llc_id = null;
  return payload;
}

/** Form-state fields for a saved ride (edit prefill). */
export function rideFormFromRecord(ride) {
  return {
    appointment_category: ride?.appointment_category || CATEGORY_MEDICAL,
    other_subtype: ride?.other_subtype || "",
    other_subtype_text: ride?.other_subtype_text || "",
    driver_id: ride?.driver_id || "",
    driver_other_name: ride?.driver_other_name || "",
    driver_other_rate: ride?.driver_other_rate ?? "",
    extra_mileage: !!ride?.extra_mileage,
    extra_mileage_amount: ride?.extra_mileage_amount ?? "",
    total_hours: ride?.total_hours ?? "",
    wheelchair: !!ride?.wheelchair,
    override_on: ride?.override_total != null,
    override_total: ride?.override_total ?? "",
    driver_pay_mode: driverPayModeFromRecord(ride),
    driver_pay_amount: ride?.driver_pay_amount != null && Number(ride.driver_pay_amount) > 0 ? ride.driver_pay_amount : "",
    destination_address: ride?.destination_address || "",
    destination_phone: ride?.destination_phone || "",
  };
}

export const EMPTY_RIDE_FORM = {
  appointment_category: "",
  other_subtype: "",
  other_subtype_text: "",
  driver_id: "",
  driver_other_name: "",
  driver_other_rate: "",
  extra_mileage: false,
  extra_mileage_amount: "",
  total_hours: "",
  wheelchair: false,
  override_on: false,
  override_total: "",
  driver_pay_mode: DRIVER_PAY_OUTSIDE,
  driver_pay_amount: "",
  destination_address: "",
  destination_phone: "",
};

/**
 * The provider this ride goes to, from the resident record: the PCP for a
 * Medical ride, the dentist for Other → Dental, else null (no suggestion).
 *   { kind: "pcp" | "dentist", label, name, address, phone, missing }
 * `missing` is true when nothing usable is on file (show the reminder).
 * A Cheema PCP has no stored name or phone, so it is named "Cheema PCP".
 */
export function rideProvider(resident, form) {
  const category = form?.appointment_category;
  if (category === CATEGORY_MEDICAL) {
    const cheema = resident?.pcp_status === "cheema" || (!resident?.pcp_status && resident?.cheema_pcp === true);
    // A Cheema resident may still carry an old "existing" PCP name/phone from
    // before the switch, so those are read only when the PCP is not Cheema.
    const name = cheema ? "Cheema PCP" : (resident?.current_pcp_name || "").trim();
    const address = (resident?.pcp_address || "").trim();
    const phone = cheema ? "" : (resident?.current_pcp_phone || "").trim();
    return { kind: "pcp", label: "PCP", name, address, phone, missing: !name && !address && !phone };
  }
  if (category === CATEGORY_OTHER && form?.other_subtype === "dental") {
    const name = (resident?.dentist_name || "").trim();
    const address = (resident?.dentist_address || "").trim();
    const phone = (resident?.dentist_phone || "").trim();
    return { kind: "dentist", label: "dentist", name, address, phone, missing: !name && !address && !phone };
  }
  return null;
}

export const PAYOUT_STATUS_BADGE = {
  payer_not_set: { label: "Payer not set", className: "bg-red-100 text-red-700 border border-red-200" },
  unpaid:        { label: "Driver unpaid", className: "bg-amber-100 text-amber-800" },
  paid:          { label: "Driver paid",   className: "bg-emerald-100 text-emerald-700" },
  excluded:      null, // nothing to pay — no badge
};

export { TRANSPORT_TYPE_MOTIVECARE, TRANSPORT_TYPE_PRIVATE };

// ── Who pays (Phase 3) ──────────────────────────────────────────────────────
// Only LLC and Resident/RP-backbill rides go on the driver payout report; only
// Resident/RP-backbill rides get a PNI charge (made by the database trigger
// transport_ride_pni_sync). MotiveCare and "pays the company directly" rides
// are logged but excluded from both.
export const PAYERS = [
  { value: "llc",         label: "LLC",         needsDriver: true },
  { value: "resident_rp", label: "Resident/RP", needsDriver: false },
  { value: "motivecare",  label: "MotiveCare",  needsDriver: false },
  // TKT-01086: the resident has no PNI account and staff drove them, so the
  // home absorbs the cost and wants it back later (e.g. from the MasterCare
  // wrap). No driver payout, no PNI charge (transport_ride_pni_sync only acts
  // on resident_rp + backbill); the amount is covered_charge, kept apart from
  // ride_total, and stays "to recover" until covered_recovered_on is set.
  { value: "home_covered", label: "Home covers (no PNI)", needsDriver: false,
    hint: "Staff drove them and the home pays for now. Enter the charge; it stays on the to-recover total until marked recovered." },
];
export const RESIDENT_PAY_METHODS = [
  { value: "backbill", label: "Backbill this resident", needsDriver: true,
    hint: "The LLC pays the driver and the ride is charged to the resident's PNI account." },
  { value: "pays_company_directly", label: "Pays the transport company directly", needsDriver: false,
    hint: "No PNI charge and no driver payout. The ride is still logged." },
];
const PAYER_LABEL = Object.fromEntries(PAYERS.map(p => [p.value, p.label]));

/** Why the payer choice can't be saved yet, or null. Mirrors the DB CHECKs. */
export function payerChoiceError({ payer, method, hasDriver, coveredCharge }) {
  if (!payer) return "Choose who is paying.";
  if (payer === "home_covered") {
    const n = Number(coveredCharge);
    if (coveredCharge === "" || coveredCharge == null || !Number.isFinite(n) || n <= 0) {
      return "Enter the charge the home is covering (more than $0).";
    }
    return null;
  }
  if (payer === "resident_rp" && !method) return "Choose backbill or pays the company directly.";
  if (!hasDriver && (payer === "llc" || (payer === "resident_rp" && method === "backbill"))) {
    return "Choose a driver on the ride first — the LLC can only pay one of our drivers.";
  }
  return null;
}

/** "LLC", "Resident/RP – backbill", "Resident/RP – pays company", "MotiveCare", or "". */
export function payerLabel(ride) {
  if (!ride?.who_pays) return "";
  if (ride.who_pays !== "resident_rp") return PAYER_LABEL[ride.who_pays] || ride.who_pays;
  return ride.resident_pay_method === "backbill" ? "Resident/RP – backbill" : "Resident/RP – pays company";
}

/** Rides still waiting for a payer (drives the tab warning). Cancelled rides don't count. */
export function ridesNeedingPayer(rides = []) {
  return rides.filter(r => r?.payout_status === "payer_not_set");
}

// ── Home-covered rides (TKT-01086) ──────────────────────────────────────────

/** True for a ride the home is covering for a resident with no PNI account. */
export function isHomeCovered(ride) {
  return ride?.who_pays === "home_covered";
}

/** Home-covered rides not yet recovered. Cancelled rides don't count. */
export function ridesToRecover(rides = []) {
  return rides.filter(r => isHomeCovered(r) && !r.covered_recovered_on && r.status !== "cancelled");
}

/** Sum still to recover, rounded to cents. */
export function amountToRecover(rides = []) {
  const cents = ridesToRecover(rides).reduce((t, r) => t + Math.round(Number(r.covered_charge || 0) * 100), 0);
  return cents / 100;
}
