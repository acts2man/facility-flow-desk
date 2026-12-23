import { describe, it, expect, vi } from "vitest";
vi.mock("@/api/base44Client", () => ({ base44: {} }));
import {
  rideFormError, buildRidePayload, rideCategoryLabel, rideDriverName, rideFormFromRecord,
  usesDriver, EMPTY_RIDE_FORM, driverRateSummary,
} from "../transportRides";

const gina = { id: "g", display_name: "Gina Walker", base_rate: 100, included_miles: 20, wheelchair_addon: null, included_hours: 4, extra_half_hour_rate: 25 };
const compass = { id: "c", display_name: "Compass Care Rides LLC", base_rate: 150, wheelchair_addon: 25, included_hours: 4, extra_half_hour_rate: 25 };
const other = { id: "o", display_name: "Other (write in)", is_write_in: true, base_rate: null, included_hours: 4, extra_half_hour_rate: 25 };

const form = (patch) => ({ ...EMPTY_RIDE_FORM, transport_type: "private", appointment_date: "2026-10-20", ...patch });

describe("rideFormError", () => {
  it("requires Medical or Other first", () => {
    expect(rideFormError(form({}), null)).toMatch(/Medical or Other/);
  });
  it("Other needs a subtype, and written-in text for subtype Other", () => {
    expect(rideFormError(form({ appointment_category: "other" }), gina)).toMatch(/kind of appointment/);
    expect(rideFormError(form({ appointment_category: "other", other_subtype: "other" }), gina)).toMatch(/Write in what/);
  });
  it("a driver ride needs a driver; a MotiveCare medical ride does not", () => {
    expect(rideFormError(form({ appointment_category: "medical" }), null)).toMatch(/driver/);
    expect(rideFormError(form({ appointment_category: "medical", transport_type: "motivecare" }), null)).toBeNull();
  });
  it("write-in driver needs a name, then both pay and charge answers", () => {
    const b = { appointment_category: "medical", driver_id: "o" };
    expect(rideFormError(form(b), other)).toMatch(/name/);
    expect(rideFormError(form({ ...b, driver_other_name: "Bob" }), other)).toMatch(/paying this driver/);
    expect(rideFormError(form({ ...b, driver_other_name: "Bob", pay_driver: "yes" }), other)).toMatch(/what we pay/);
    expect(rideFormError(form({ ...b, driver_other_name: "Bob", pay_driver: "yes", pay_amount: "50" }), other)).toMatch(/charging the resident/);
    expect(rideFormError(form({ ...b, driver_other_name: "Bob", pay_driver: "yes", pay_amount: "50", charge_resident: "yes" }), other)).toMatch(/what we charge/);
    expect(rideFormError(form({ ...b, driver_other_name: "Bob", pay_driver: "yes", pay_amount: "50", charge_resident: "yes", charge_amount: "150" }), other)).toBeNull();
    expect(rideFormError(form({ ...b, driver_other_name: "Bob", pay_driver: "no", charge_resident: "no" }), other)).toBeNull();
  });
  it("extra mileage ticked needs an amount", () => {
    const base = { appointment_category: "medical", driver_id: "g", pay_driver: "no", charge_resident: "no" };
    expect(rideFormError(form({ ...base, extra_mileage: true }), gina)).toMatch(/mileage/);
  });
});

describe("buildRidePayload", () => {
  it("never sends database-owned fields", () => {
    const p = buildRidePayload(form({ appointment_category: "medical", driver_id: "g", total_hours: "5" }), gina);
    expect(p).not.toHaveProperty("calculated_total");
    expect(p).not.toHaveProperty("vendor_id");
    expect(p).not.toHaveProperty("rate_snapshot");
    expect(p).not.toHaveProperty("llc_id");
    expect(p.total_hours).toBe(5);
  });
  it("clears write-in and wheelchair fields that don't apply to the driver", () => {
    const p = buildRidePayload(form({ appointment_category: "medical", driver_id: "g", wheelchair: true,
      driver_other_name: "x", driver_other_rate: "5" }), gina);
    expect(p).toMatchObject({ wheelchair: false, driver_other_name: null, driver_other_rate: null });
    const c = buildRidePayload(form({ appointment_category: "medical", driver_id: "c", wheelchair: true }), compass);
    expect(c.wheelchair).toBe(true);
  });
  it("drops the mileage amount when unticked; no override when the charge equals the rate", () => {
    const p = buildRidePayload(form({ appointment_category: "medical", driver_id: "g", extra_mileage: false,
      extra_mileage_amount: "30", pay_driver: "yes", pay_amount: "100", charge_resident: "yes", charge_amount: "100" }), gina);
    expect(p).toMatchObject({ extra_mileage: false, extra_mileage_amount: null, override_total: null });
  });
  it("Other keeps its subtype; Medical never has one", () => {
    expect(buildRidePayload(form({ appointment_category: "other", other_subtype: "dmv", driver_id: "g" }), gina))
      .toMatchObject({ appointment_category: "other", other_subtype: "dmv", other_subtype_text: null });
    expect(buildRidePayload(form({ appointment_category: "medical", other_subtype: "dmv", driver_id: "g" }), gina))
      .toMatchObject({ other_subtype: null });
  });
  it("a MotiveCare medical ride clears every driver field", () => {
    const p = buildRidePayload(form({ appointment_category: "medical", transport_type: "motivecare", driver_id: "g" }), gina);
    expect(p).toMatchObject({ driver_id: null, total_hours: null, wheelchair: false, override_total: null });
  });
  it("re-derives the LLC when the date moves on an unpaid ride, never on a paid one", () => {
    const f = form({ appointment_category: "medical", driver_id: "g", appointment_date: "2026-10-25" });
    expect(buildRidePayload(f, gina, { appointment_date: "2026-10-20" }).llc_id).toBeNull();
    expect(buildRidePayload(f, gina, { appointment_date: "2026-10-20", contractor_payment_id: "p" })).not.toHaveProperty("llc_id");
    expect(buildRidePayload(f, gina, { appointment_date: "2026-10-25" })).not.toHaveProperty("llc_id");
  });
});

describe("labels", () => {
  it("category and driver names", () => {
    expect(rideCategoryLabel({})).toBe("Medical");
    expect(rideCategoryLabel({ appointment_category: "other", other_subtype: "social_security" })).toBe("Social Security Office");
    expect(rideCategoryLabel({ appointment_category: "other", other_subtype: "other", other_subtype_text: "Bank" })).toBe("Bank");
    expect(rideDriverName({ driver_id: "o", driver_other_name: "Bob" }, { o: other })).toBe("Bob");
    expect(rideDriverName({ driver_id: "g" }, { g: gina })).toBe("Gina Walker");
    expect(rideDriverName({ transport_type: "private", private_company: "compass" }, {})).toBe("Compass");
    expect(driverRateSummary(gina)).toBe("$100 per ride · includes up to 20 miles from home");
  });
  it("round-trips a saved ride into the form", () => {
    const f = rideFormFromRecord({ appointment_category: "other", other_subtype: "dmv", driver_id: "g", extra_mileage: true, extra_mileage_amount: 10,
      who_pays: "resident_rp", resident_pay_method: "backbill", ride_total: 90, payout_amount: 65 });
    expect(f).toMatchObject({ extra_mileage: true, extra_mileage_amount: 10, pay_driver: "yes", pay_amount: "65", charge_resident: "yes", charge_amount: "90" });
    expect(usesDriver({ ...f, transport_type: "private" })).toBe(true);
  });
});

import { rideProvider } from "../transportRides";

describe("rideProvider (destination from the resident's PCP / dentist)", () => {
  const res = {
    pcp_status: "existing", current_pcp_name: "Dr. Lee", current_pcp_phone: "(916) 555-1000", pcp_address: "1 Oak St",
    dentist_name: "Smile Dental", dentist_address: "2 Elm St", dentist_phone: "(916) 555-2000",
  };
  it("Medical → PCP; Other/Dental → dentist; other subtypes → none", () => {
    expect(rideProvider(res, { appointment_category: "medical" }))
      .toMatchObject({ kind: "pcp", name: "Dr. Lee", address: "1 Oak St", phone: "(916) 555-1000", missing: false });
    expect(rideProvider(res, { appointment_category: "other", other_subtype: "dental" }))
      .toMatchObject({ kind: "dentist", name: "Smile Dental", address: "2 Elm St", missing: false });
    expect(rideProvider(res, { appointment_category: "other", other_subtype: "dmv" })).toBeNull();
    expect(rideProvider(res, { appointment_category: "" })).toBeNull();
  });
  it("flags missing providers for the reminder", () => {
    expect(rideProvider({}, { appointment_category: "medical" })).toMatchObject({ missing: true, label: "PCP" });
    expect(rideProvider({}, { appointment_category: "other", other_subtype: "dental" })).toMatchObject({ missing: true, label: "dentist" });
  });
  it("a Cheema PCP is named Cheema PCP and ignores a stale existing-PCP name/phone", () => {
    expect(rideProvider({ ...res, pcp_status: "cheema" }, { appointment_category: "medical" }))
      .toMatchObject({ name: "Cheema PCP", phone: "", address: "1 Oak St", missing: false });
  });
  it("saves the destination snapshot on the ride, blanks as null", () => {
    const p = buildRidePayload({ ...EMPTY_RIDE_FORM, appointment_category: "medical", transport_type: "motivecare",
      destination_address: " 1 Oak St ", destination_phone: "" }, null);
    expect(p).toMatchObject({ destination_address: "1 Oak St", destination_phone: null });
    expect(rideFormFromRecord({ destination_address: "1 Oak St" }).destination_address).toBe("1 Oak St");
  });
});

import { payerChoiceError, payerLabel, ridesNeedingPayer } from "../transportRides";

describe("who pays", () => {
  it("requires a payer, and the second answer for Resident/RP", () => {
    expect(payerChoiceError({ payer: "", hasDriver: true })).toMatch(/who is paying/);
    expect(payerChoiceError({ payer: "resident_rp", method: "", hasDriver: true })).toMatch(/backbill/);
    expect(payerChoiceError({ payer: "resident_rp", method: "backbill", hasDriver: true })).toBeNull();
    expect(payerChoiceError({ payer: "motivecare", hasDriver: false })).toBeNull();
  });
  it("LLC and backbill need one of our drivers (mirrors the DB CHECK)", () => {
    expect(payerChoiceError({ payer: "llc", hasDriver: false })).toMatch(/driver/);
    expect(payerChoiceError({ payer: "resident_rp", method: "backbill", hasDriver: false })).toMatch(/driver/);
    expect(payerChoiceError({ payer: "resident_rp", method: "pays_company_directly", hasDriver: false })).toBeNull();
  });
  it("labels and the payer-not-set list", () => {
    expect(payerLabel({ who_pays: "resident_rp", resident_pay_method: "backbill" })).toBe("Resident/RP – backbill");
    expect(payerLabel({ who_pays: "llc" })).toBe("LLC");
    expect(payerLabel({})).toBe("");
    expect(ridesNeedingPayer([{ payout_status: "payer_not_set" }, { payout_status: "excluded" }])).toHaveLength(1);
  });
});

describe("Other rides through MotiveCare", () => {
  const brokerRide = (patch = {}) => form({
    appointment_category: "other", other_subtype: "dmv", transport_type: "motivecare",
    ...patch,
  });

  it("requires an Other subtype and any written-in purpose without requiring a driver", () => {
    expect(rideFormError(brokerRide(), null)).toBeNull();
    expect(rideFormError(brokerRide({ other_subtype: "" }), null)).toMatch(/kind of appointment/);
    expect(rideFormError(brokerRide({ other_subtype: "other" }), null)).toMatch(/Write in what/);
  });

  it("saves the subtype and clears stale private-driver data", () => {
    const ride = brokerRide({
      other_subtype: "other", other_subtype_text: "Document pickup", driver_id: "g",
      total_hours: 4, extra_mileage: true, extra_mileage_amount: 15, wheelchair: true, override_on: true, override_total: 90,
    });
    expect(buildRidePayload(ride, gina)).toMatchObject({
      appointment_category: "other", other_subtype: "other", other_subtype_text: "Document pickup",
      driver_id: null, driver_other_name: null, driver_other_rate: null, total_hours: null,
      extra_mileage: false, extra_mileage_amount: null, wheelchair: false, override_total: null,
    });
  });

  it("reopens a saved Other MotiveCare ride with the same subtype", () => {
    const original = brokerRide({ other_subtype: "dental" });
    const saved = { transport_type: original.transport_type, ...buildRidePayload(original, null) };
    const reopened = { ...saved, ...rideFormFromRecord(saved) };
    expect(reopened).toMatchObject({ appointment_category: "other", other_subtype: "dental", transport_type: "motivecare" });
    expect(rideFormError(reopened, null)).toBeNull();
  });

  it("still requires a driver for a private Other ride", () => {
    const ride = brokerRide({ transport_type: "private" });
    expect(rideFormError(ride, null)).toMatch(/driver/);
    expect(rideFormError({ ...ride, driver_id: gina.id, pay_driver: "yes", pay_amount: "100", charge_resident: "no" }, gina)).toBeNull();
  });
});

describe("driver pay and resident charge are separate (owner rule 2026-12-23)", () => {
  const writeIn = { id: "w", is_write_in: true, included_hours: 4, extra_half_hour_rate: 25 };
  const jim = { id: "j", display_name: "Jim", base_rate: 65, included_hours: 4, extra_half_hour_rate: 25, wheelchair_addon: null };
  const base = { ...form({}), appointment_category: "medical", driver_id: "w", driver_other_name: "Dylan Williams" };

  it("write-in caregiver: pay $50 goes to driver pay, charge $150 is the resident charge", () => {
    const p = buildRidePayload({ ...base, pay_driver: "yes", pay_amount: "50", charge_resident: "yes", charge_amount: "150" }, writeIn);
    expect(p).toMatchObject({ driver_pay_amount: 50, override_total: 150, who_pays: "resident_rp", resident_pay_method: "backbill" });
    // The typed pay is the write-in's rate, so the calculated price is NOT the charge.
    expect(p.driver_other_rate).toBe(50);
  });
  it("listed driver (Jim): pay $65, charge $100", () => {
    const p = buildRidePayload({ ...base, driver_id: "j", driver_other_name: "", pay_driver: "yes", pay_amount: "65", charge_resident: "yes", charge_amount: "100" }, jim);
    expect(p).toMatchObject({ driver_pay_amount: 65, override_total: 100, who_pays: "resident_rp", driver_other_rate: null });
  });
  it("overseer drives, not paid, resident charged: pay 0 (off payouts), charge kept", () => {
    const p = buildRidePayload({ ...base, pay_driver: "no", charge_resident: "yes", charge_amount: "150" }, writeIn);
    expect(p).toMatchObject({ driver_pay_amount: 0, override_total: 150, who_pays: "resident_rp", resident_pay_method: "backbill" });
  });
  it("paid but not charged: company pays, no PNI charge", () => {
    const p = buildRidePayload({ ...base, pay_driver: "yes", pay_amount: "50", charge_resident: "no" }, writeIn);
    expect(p).toMatchObject({ driver_pay_amount: 50, override_total: null, who_pays: "llc", resident_pay_method: null });
  });
  it("editing a write-in keeps its saved rate, so extras on the price never move", () => {
    const editing = { driver_id: "w", driver_other_rate: 150, who_pays: "llc", payout_amount: 150, ride_total: 150 };
    const p = buildRidePayload({ ...base, pay_driver: "yes", pay_amount: "50", charge_resident: "no" }, writeIn, editing);
    expect(p.driver_other_rate).toBe(150);
    expect(p.driver_pay_amount).toBe(50);
  });
  it("an unchanged re-save leaves money and payer out (paid-ride lock never trips)", () => {
    const editing = { driver_id: "j", driver_other_rate: null, total_hours: null, extra_mileage_amount: null, wheelchair: false,
      who_pays: "resident_rp", resident_pay_method: "backbill", payout_amount: 65, ride_total: 100, appointment_date: "2026-10-20" };
    const p = buildRidePayload({ ...base, driver_id: "j", driver_other_name: "", ...rideFormFromRecord(editing) }, jim, editing);
    for (const k of ["driver_pay_amount", "override_total", "who_pays", "resident_pay_method"]) expect(k in p).toBe(false);
  });
  it("a ride whose payer was set elsewhere keeps payer and amounts, and skips the two questions", () => {
    const editing = { driver_id: "j", who_pays: "motivecare", payout_amount: 65, ride_total: 65 };
    expect(rideFormError({ ...base, driver_id: "j", pay_driver: "", charge_resident: "" }, jim, editing)).toBeNull();
    const p = buildRidePayload({ ...base, driver_id: "j", pay_driver: "", charge_resident: "" }, jim, editing);
    for (const k of ["driver_pay_amount", "override_total", "who_pays"]) expect(k in p).toBe(false);
  });
  it("'Answer the pay and charge questions instead' takes a special payer back, clearing home-covered fields", () => {
    const editing = { driver_id: "j", who_pays: "home_covered", covered_charge: 80, payout_amount: 65, ride_total: 65 };
    const f = { ...base, driver_id: "j", manage_money: true, pay_driver: "yes", pay_amount: "65", charge_resident: "yes", charge_amount: "120" };
    expect(rideFormError({ ...f, charge_resident: "" }, jim, editing)).toMatch(/charging the resident/);
    expect(buildRidePayload(f, jim, editing)).toMatchObject({
      who_pays: "resident_rp", resident_pay_method: "backbill", driver_pay_amount: 65, override_total: 120,
      covered_charge: null, covered_recovered_on: null, covered_recovered_note: null,
    });
  });
  it("reads a saved ride back into the two answers", () => {
    expect(rideFormFromRecord({ driver_id: "w", who_pays: "llc", payout_amount: 0 })).toMatchObject({ pay_driver: "no", charge_resident: "no" });
    expect(rideFormFromRecord({ driver_id: "w", who_pays: "resident_rp", resident_pay_method: "backbill", payout_amount: 50, ride_total: 150 }))
      .toMatchObject({ pay_driver: "yes", pay_amount: "50", charge_resident: "yes", charge_amount: "150" });
  });
});

describe("family / responsible party appointment", () => {
  const fam = form({ transport_type: "family", appointment_category: "medical", driver_id: "g", pay_driver: "yes", pay_amount: "50" });
  it("needs no driver, pay or charge answer", () => {
    expect(rideFormError(fam, null)).toBeNull();
  });
  it("saves payer family with every driver, pay and charge field empty", () => {
    expect(buildRidePayload(fam, gina)).toMatchObject({
      who_pays: "family", resident_pay_method: null, driver_pay_amount: null,
      driver_id: null, driver_other_name: null, driver_other_rate: null, override_total: null,
    });
  });
});

describe("driver pay is only sent when it says something", () => {
  const writeIn = { id: "o", is_write_in: true };
  const base = { appointment_category: "medical", appointment_date: "2026-12-01", driver_id: "o",
    driver_other_name: "Bob", driver_other_rate: "80", driver_pay_mode: "outside" };
  it("leaves the key out on an ordinary save", () => {
    expect("driver_pay_amount" in buildRidePayload({ ...base }, writeIn)).toBe(false);
  });
  it("sends null to clear a pay that was set", () => {
    const p = buildRidePayload({ ...base }, writeIn, { appointment_date: "2026-12-01", driver_pay_amount: 50 });
    expect("driver_pay_amount" in p).toBe(true);
    expect(p.driver_pay_amount).toBeNull();
  });
});
