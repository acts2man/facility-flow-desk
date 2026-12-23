// Ride helpers for the PCP & Transportation tab (resident_transportation rows).
//
// A "ride" is any resident_transportation row. Its category is Medical or
// Other (Dental / DMV / Social Security Office / written-in). Either category
// can use Modivcare (transport_type 'motivecare'), one of our drivers
// (transport_type 'private'), or family / a responsible party (transport_type
// 'family': a reminder only, no driver, no pay, no charge).
//
// The DATABASE owns pricing, the paying LLC and the driver's vendor (trigger
// transport_ride_before_write, migration 20261013171758). The form only sends
// the inputs; buildRidePayload() below never sends calculated_total,
// vendor_id or rate_snapshot.

import { TRANSPORT_TYPE_MOTIVECARE, TRANSPORT_TYPE_PRIVATE, TRANSPORT_TYPE_FAMILY, transportType, privateCompanyName } from "@/lib/transportationType";
import { calcRideTotalForDriver } from "@/lib/transportRidePricing";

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
  if (driver.is_write_in) return "Write in the driver's name, then what we pay them and what we charge the resident.";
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

// Driver pay and resident charge are two separate answers (owner rule
// 2026-12-23). What we pay the driver goes to Transportation Payouts only
// (driver_pay_amount, read through the generated payout_amount); what we charge
// the resident goes to the PNI back bill only (ride_total = coalesce(override_total,
// calculated_total), read by transport_ride_pni_sync). Neither is ever copied
// into the other.
//   pay_driver      "yes" | "no"   (+ pay_amount)
//   charge_resident "yes" | "no"   (+ charge_amount)
// charge "yes" -> who_pays resident_rp / backbill; "no" -> who_pays llc.
export const YES = "yes";
export const NO = "no";

// Payers the ride form does not manage (set with "Change payer"): the form
// leaves the payer and both amounts exactly as they are.
export function hasSpecialPayer(ride, form = null) {
  // "Answer the pay / charge questions instead" on the edit form takes it back.
  if (form?.manage_money) return false;
  if (!ride?.who_pays) return false;
  if (ride.who_pays === "llc") return false;
  if (ride.who_pays === "resident_rp" && ride.resident_pay_method === "backbill") return false;
  return true;
}

const num2 = (v) => (v === null || v === undefined || v === "" ? null : Math.round(Number(v) * 100) / 100);

/** Driver pay to store: the typed amount, or 0 when we are not paying the driver. */
export function driverPayAmountFor(form) {
  if (form.pay_driver === NO) return 0;
  if (form.pay_driver === YES) return num2(form.pay_amount);
  return null;
}

/** Pay / charge answers for a saved ride (edit prefill). */
export function payChargeFromRecord(ride) {
  if (!ride?.driver_id) return { pay_driver: "", pay_amount: "", charge_resident: "", charge_amount: "" };
  const pay = ride.payout_amount ?? ride.driver_pay_amount ?? ride.ride_total;
  const payN = pay == null ? null : Number(pay);
  let charge_resident = "";
  if (ride.who_pays === "resident_rp" && ride.resident_pay_method === "backbill") charge_resident = YES;
  else if (ride.who_pays === "llc") charge_resident = NO;
  return {
    pay_driver: payN == null ? "" : (payN > 0 ? YES : NO),
    pay_amount: payN != null && payN > 0 ? String(payN) : "",
    charge_resident,
    charge_amount: charge_resident === YES && ride.ride_total != null ? String(Number(ride.ride_total)) : "",
  };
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
 * `editing` is the saved ride (or null for a new one).
 */
export function rideFormError(form, driver, editing = null) {
  if (!form?.appointment_category) return "Choose Medical or Other.";
  if (form.appointment_category === CATEGORY_OTHER) {
    if (!form.other_subtype) return "Choose the kind of appointment (Dental, DMV, Social Security Office or Other).";
    if (form.other_subtype === "other" && blank(form.other_subtype_text)) return "Write in what the appointment is for.";
  }
  if (!usesDriver(form)) return null;
  if (!form.driver_id || !driver) return "Choose the driver.";
  if (driver.is_write_in && blank(form.driver_other_name)) return "Write in the driver's name.";
  if (!blank(form.total_hours) && !(Number(form.total_hours) >= 0)) return "Total hours must be 0 or more.";
  if (form.extra_mileage && (blank(form.extra_mileage_amount) || !(Number(form.extra_mileage_amount) >= 0))) {
    return "Enter the extra mileage amount agreed with the driver.";
  }
  if (hasSpecialPayer(editing, form)) return null; // payer and amounts are left as they are
  if (form.pay_driver !== YES && form.pay_driver !== NO) return "Answer: are we paying this driver?";
  if (form.pay_driver === YES && (blank(form.pay_amount) || !(Number(form.pay_amount) > 0))) {
    return "Enter what we pay the driver (more than $0), or choose No.";
  }
  if (form.charge_resident !== YES && form.charge_resident !== NO) return "Answer: are we charging the resident?";
  if (form.charge_resident === YES && (blank(form.charge_amount) || !(Number(form.charge_amount) > 0))) {
    return "Enter what we charge the resident (more than $0), or choose No.";
  }
  return null;
}

const sameNum = (a, b) => (a == null || a === "" ? null : Number(a)) === (b == null || b === "" ? null : Number(b));

/**
 * The ride columns to write for this form. Merged into the tab's existing
 * MotiveCare / private payload. A ride without one of our drivers clears every
 * driver field.
 *
 * Driver ride:
 *   - driver_pay_amount = what we pay the driver (0 = not paying -> excluded
 *     from Transportation Payouts).
 *   - who_pays = resident_rp / backbill when charging the resident, llc when not.
 *   - The resident charge is ride_total: override_total is the typed charge when
 *     it differs from the calculated rate.
 *   - A written-in driver's rate (driver_other_rate) is the pay amount on a new
 *     ride; on an edit the saved rate is kept.
 * Rides whose payer was set to something else ("Change payer": MotiveCare,
 * pays the company directly, home covers) keep their payer and amounts.
 *
 * When an edit changes neither amount, the payer nor the pricing inputs, the
 * amount and payer columns are left out, so re-saving a paid ride never trips
 * its paid-ride lock.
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
      wheelchair: false, override_total: null,
    });
    // Clear a driver pay only when one was set, so a MotiveCare save never
    // depends on the column.
    if (editing?.driver_pay_amount != null) payload.driver_pay_amount = null;
    // Family / responsible party drives: a reminder only. Payer 'family'
    // keeps it off Transportation Payouts (payout_status 'excluded') and off
    // the PNI back bill (transport_ride_pni_sync acts on resident_rp +
    // backbill only), and it never asks "Who is paying?".
    if (transportType(form) === TRANSPORT_TYPE_FAMILY) {
      Object.assign(payload, { who_pays: "family", resident_pay_method: null, driver_pay_amount: null });
    }
  } else {
    const special = hasSpecialPayer(editing, form);
    const writeIn = !!driver?.is_write_in;
    const pay = driverPayAmountFor(form);
    const charging = form.charge_resident === YES;
    const charge = charging ? num2(form.charge_amount) : null;
    let rate = null;
    if (writeIn) {
      if (editing && editing.driver_id === form.driver_id && editing.driver_other_rate != null) rate = Number(editing.driver_other_rate);
      else rate = pay ?? 0;
    }
    const pricing = {
      driver_id: form.driver_id,
      driver_other_name: writeIn ? form.driver_other_name.trim() : null,
      driver_other_rate: writeIn ? rate : null,
      extra_mileage: !!form.extra_mileage,
      extra_mileage_amount: form.extra_mileage ? money(form.extra_mileage_amount) : null,
      total_hours: blank(form.total_hours) ? null : Number(form.total_hours),
      wheelchair: driver?.wheelchair_addon != null ? !!form.wheelchair : false,
    };
    Object.assign(payload, pricing);

    if (!special) {
      const calc = calcRideTotalForDriver(driver, { ...form, ...pricing });
      const money3 = {
        override_total: charging && !sameNum(charge, calc) ? charge : null,
        driver_pay_amount: pay,
        who_pays: charging ? "resident_rp" : "llc",
        resident_pay_method: charging ? "backbill" : null,
      };
      const pricingSame = !!editing
        && editing.driver_id === pricing.driver_id
        && sameNum(editing.driver_other_rate, pricing.driver_other_rate)
        && sameNum(editing.total_hours, pricing.total_hours)
        && sameNum(editing.extra_mileage_amount, pricing.extra_mileage_amount)
        && !!editing.wheelchair === pricing.wheelchair;
      const unchanged = pricingSame
        && sameNum(editing.payout_amount, pay)
        && (charging ? sameNum(editing.ride_total, charge) : true)
        && editing.who_pays === money3.who_pays
        && (editing.resident_pay_method ?? null) === money3.resident_pay_method;
      if (!unchanged) {
        Object.assign(payload, money3);
        // Leaving "home covers" clears its charge and recovery fields
        // (resident_transportation_home_covered_check).
        if (editing?.who_pays === "home_covered") {
          Object.assign(payload, { covered_charge: null, covered_recovered_on: null, covered_recovered_note: null });
        }
      }
    }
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
    extra_mileage: !!ride?.extra_mileage,
    extra_mileage_amount: ride?.extra_mileage_amount ?? "",
    total_hours: ride?.total_hours ?? "",
    wheelchair: !!ride?.wheelchair,
    ...payChargeFromRecord(ride),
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
  extra_mileage: false,
  extra_mileage_amount: "",
  total_hours: "",
  wheelchair: false,
  pay_driver: "",
  pay_amount: "",
  charge_resident: "",
  charge_amount: "",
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
  { value: "motivecare",  label: "Modivcare",   needsDriver: false },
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
// 'family' is set only by the "Family / responsible party" appointment type,
// never picked in the payer dialog, so it is not in PAYERS.
const PAYER_LABEL = {
  ...Object.fromEntries(PAYERS.map(p => [p.value, p.label])),
  family: "Family / responsible party",
};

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
