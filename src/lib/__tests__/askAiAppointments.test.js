import { describe, it, expect } from "vitest";
import { buildAppointmentProposal, matchDriver, pickResident } from "../../../supabase/functions/_shared/askAiAppointments.ts";

const NOW = new Date("2026-12-30T06:00:00Z");
const resident = { id: "r1", name: "Pat Example", status: "active", home: "Home #4", pcp: { name: "Dr. Lee", address: "1 Main", phone: "916-555-0100" } };
const drivers = [
  { id: "d1", driver_key: "timoci_nakalevu", display_name: "Timoci Nakalevu (Jim)", is_write_in: false, active: true },
  { id: "d2", driver_key: "other", display_name: "Other (write in)", is_write_in: true, active: true },
];
const base = { date: "2027-01-16", time: "09:00", visit_type: "pcp", transport: "driver", driver_name: "Lyft", pay_driver: "no", charge_resident: "no" };

describe("askAiAppointments", () => {
  it("Lyft PCP visit, not charging the resident, builds a card and form", () => {
    const r = buildAppointmentProposal(base, resident, drivers, NOW);
    expect(r.proposal.action).toBe("resident_appointment_add");
    expect(r.proposal.lines).toContain("Charge the resident: No");
    const f = r.proposal.args.form;
    expect(f).toMatchObject({ transport_type: "private", driver_id: "d2", driver_other_name: "Lyft", pay_driver: "no", appointment_category: "medical", destination: "Dr. Lee" });
  });
  it("listed driver is matched by name", () => {
    expect(matchDriver(drivers, "jim").driver.id).toBe("d1");
  });
  it("charging the resident is never done from chat", () => {
    const r = buildAppointmentProposal({ ...base, charge_resident: "yes" }, resident, drivers, NOW);
    expect(r.form_needed).toMatch(/not done from chat/);
  });
  it("asks when charge, pay, date or time is missing", () => {
    expect(buildAppointmentProposal({ ...base, charge_resident: "" }, resident, drivers, NOW).error).toMatch(/charging the resident/);
    expect(buildAppointmentProposal({ ...base, pay_driver: "" }, resident, drivers, NOW).error).toMatch(/paying this driver/);
    expect(buildAppointmentProposal({ ...base, pay_driver: "yes" }, resident, drivers, NOW).error).toMatch(/How much/);
    expect(buildAppointmentProposal({ ...base, time: "" }, resident, drivers, NOW).error).toMatch(/time/);
    expect(buildAppointmentProposal({ ...base, date: "2026-12-01" }, resident, drivers, NOW).error).toMatch(/past/);
  });
  it("modivcare goes to the form", () => {
    expect(buildAppointmentProposal({ ...base, transport: "modivcare" }, resident, drivers, NOW).form_needed).toMatch(/Modivcare/);
  });
  it("family ride is a reminder with no driver", () => {
    const r = buildAppointmentProposal({ ...base, transport: "family" }, resident, drivers, NOW);
    expect(r.proposal.args.form).toMatchObject({ transport_type: "family", driver_id: "" });
  });
  it("two people with one name are never guessed", () => {
    const other = { ...resident, id: "r2", status: "discharged" };
    expect(pickResident([resident, other]).status).toBe("one");
    expect(pickResident([resident, { ...resident, id: "r3" }]).status).toBe("many");
    expect(pickResident([]).status).toBe("none");
  });
});
