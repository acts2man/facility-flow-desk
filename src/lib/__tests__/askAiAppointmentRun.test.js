import { describe, it, expect, vi } from "vitest";
vi.mock("@/api/base44Client", () => ({ base44: { entities: {} } }));
import { buildAppointmentRow } from "@/lib/askAiAppointmentRun";

const writeIn = { id: "d2", driver_key: "other", display_name: "Other (write in)", is_write_in: true, active: true, base_rate: null, wheelchair_addon: null };
const base = { appointment_date: "2027-01-16", appointment_time: "09:00", status: "scheduled", appointment_category: "medical", other_subtype: "", other_subtype_text: "",
  pcp_appointment_note: "PCP appointment", destination: "Dr. Lee", destination_address: "1 Main", destination_phone: "", notes: "Added through Ask AI.", charge_resident: "no", charge_amount: "" };

describe("Ask AI appointment row", () => {
  it("our driver, not charging the resident, write-in driver, no pay", () => {
    const row = buildAppointmentRow("r1", { ...base, transport_type: "private", driver_id: "d2", driver_other_name: "Lyft", pay_driver: "no", pay_amount: "" }, writeIn);
    expect(row.resident_id).toBe("r1");
    expect(row.transport_type).toBe("private");
    expect(row.who_pays).toBe("llc");
    expect(row.resident_pay_method).toBeNull();
    expect(row.driver_other_name).toBe("Lyft");
    expect(row.driver_pay_amount ?? 0).toBe(0);
  });
  it("family ride is a reminder only", () => {
    const row = buildAppointmentRow("r1", { ...base, transport_type: "family", driver_id: "", driver_other_name: "", pay_driver: "", pay_amount: "" }, null);
    expect(row.who_pays).toBe("family");
    expect(row.driver_id).toBeNull();
  });
  it("never builds a charge", () => {
    expect(() => buildAppointmentRow("r1", { ...base, charge_resident: "yes", transport_type: "private", driver_id: "d2", driver_other_name: "Lyft", pay_driver: "no" }, writeIn)).toThrow(/not done from chat/);
    expect(() => buildAppointmentRow("r1", { ...base, charge_resident: "", transport_type: "family" }, null)).toThrow();
  });
  it("refuses Modivcare", () => {
    expect(() => buildAppointmentRow("r1", { ...base, transport_type: "motivecare" }, null)).toThrow(/our driver or by family/);
  });
});
