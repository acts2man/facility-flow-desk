// Overseer PCP & Transportation: the columns a save writes, and proof that no money control is reachable from the tab.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildOverseerAppointmentPayload, overseerCanEditAppointment, formFromAppointment, EMPTY_APPT_FORM, PCS_STEPS,
} from "@/lib/overseerTransportRules";

const src = (p) => fs.readFileSync(path.join(process.cwd(), p), "utf8");
const NOW = new Date("2026-12-01T12:00:00");
const ok = { ...EMPTY_APPT_FORM, appointment_date: "2026-12-20", destination: "Clinic", purpose: "Checkup", notes: "n" };

describe("appointment payload", () => {
  it("writes only plain appointment columns", () => {
    const p = buildOverseerAppointmentPayload(ok, null, "r1", NOW);
    expect(Object.keys(p).sort()).toEqual(["ambulatory_status", "appointment_date", "appointment_time", "destination", "notes", "pcs_required", "purpose", "resident_id", "status", "transport_mode"].sort());
    expect(p.pcs_required).toBe(false);
  });
  it("never contains a ride, driver, payer, rate, total, payout or file column", () => {
    const p = buildOverseerAppointmentPayload({ ...ok, ambulatory_status: "non_ambulatory", transport_mode: "wheelchair_van", pcs_audited: true }, null, "r1", NOW);
    const bad = /driver|rate|total|payer|who_pays|pay|mileage|hours|override|wheelchair$|llc|ride|file_url|amount|price|cost|transport_type|private/i;
    for (const k of Object.keys(p)) expect(k, k).not.toMatch(bad);
    expect(p.pcs_required).toBe(true);
    expect(p.pcs_audited).toBe(true);
  });
  it("PCS steps are written only for non-ambulatory", () => {
    const amb = buildOverseerAppointmentPayload({ ...ok, pcs_audited: true }, null, "r1", NOW);
    for (const [k] of PCS_STEPS) expect(k in amb).toBe(false);
  });
  it("keeps the 6-day floor for new or re-dated appointments, not for an unchanged date", () => {
    expect(() => buildOverseerAppointmentPayload({ ...ok, appointment_date: "2026-12-03" }, null, "r1", NOW)).toThrow(/at least 6 days/);
    const editing = { id: "a", appointment_date: "2026-12-03" };
    expect(() => buildOverseerAppointmentPayload({ ...ok, appointment_date: "2026-12-03" }, editing, "r1", NOW)).not.toThrow();
    expect(() => buildOverseerAppointmentPayload({ ...ok, appointment_date: "2026-12-04" }, editing, "r1", NOW)).toThrow();
  });
  it("requires a date and a specific mode for non-ambulatory", () => {
    expect(() => buildOverseerAppointmentPayload({ ...ok, appointment_date: "" }, null, "r1", NOW)).toThrow(/date is required/);
    expect(() => buildOverseerAppointmentPayload({ ...ok, ambulatory_status: "non_ambulatory" }, null, "r1", NOW)).toThrow(/specific transport mode/);
  });
  it("refuses to edit private-company and driver rides", () => {
    expect(overseerCanEditAppointment({ id: 1 })).toBe(true);
    expect(overseerCanEditAppointment({ id: 1, transport_type: "private" })).toBe(false);
    expect(overseerCanEditAppointment({ id: 1, driver_id: "d" })).toBe(false);
    expect(() => buildOverseerAppointmentPayload(ok, { id: 1, driver_id: "d" }, "r1", NOW)).toThrow(/cannot be edited here/);
  });
  it("formFromAppointment round-trips", () => {
    const f = formFromAppointment({ appointment_date: "2026-12-20", ambulatory_status: "non_ambulatory", transport_mode: "gurney_litter_van", pcs_audited: true, ride_total: 99 });
    expect(f.pcs_audited).toBe(true);
    expect("ride_total" in f).toBe(false);
  });
});

describe("hidden money controls", () => {
  const tab = src("src/components/overseer/resident/OverseerTransportTab.jsx");
  const code = tab.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  it("does not import the components or helpers that carry them", () => {
    for (const bad of ["TransportPayerDialog", "TransportDriverRatesDialog", "TransportRideDriverFields", "transportRides", "TransportationTab", "DentistSection", "RideDestinationFields", "PrescheduledPill"]) {
      expect(code, bad).not.toContain(bad);
    }
  });
  it("mentions no money field or control", () => {
    for (const bad of [/ride_total/, /who_pays/, /payer/i, /payout/i, /driver_other_rate/, /USD/, /Intl\.NumberFormat/, /Driver rates/, /Set payer/, /override_total/, /extra_mileage/, /pni-/, /\$\{?\d/]) {
      expect(code, String(bad)).not.toMatch(bad);
    }
  });
  it("writes only ResidentTransportation, ResidentTransportationProfile and the existing PCP save", () => {
    expect([...code.matchAll(/base44\.entities\.(\w+)/g)].map((m) => m[1]).sort()).toEqual(
      ["ResidentTransportation", "ResidentTransportation", "ResidentTransportation", "ResidentTransportationProfile", "ResidentTransportationProfile", "ResidentTransportationProfile"].sort());
    expect(code).toContain("saveDialogPcp");
    expect(code).not.toMatch(/\.delete\(/);
  });
});
