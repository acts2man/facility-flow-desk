// "Medicare - No PCP required" (resident.pcp_status = 'medicare_no_pcp').
// These run the save code the activation wizard and the Edit PCP dialog call
// (src/lib/pcpSave.js) against a recording fake client, and assert on what was
// written and what alerts ended up open or resolved.
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  PCP_STATUS_MEDICARE, PCP_STATUS_LABELS, medicarePcpUpdates, medicareChosenDoctor,
  resolveOverrideAlertsForMedicare,
} from "@/lib/pcpStatus";
import {
  wizardPcpResidentUpdates, pcpStepFieldsOk, fireWizardPcpAlerts, dialogPcpUpdates, saveDialogPcp,
} from "@/lib/pcpSave";
import { computeIntakeChecklist } from "@/lib/computeIntakeChecklist";
import { crmPcpText } from "@/lib/weeklyInsuranceCheck";

const RES = "9ed17829-c287-4ec0-9f58-4b3add70c02a";
const OTHER = "11111111-2222-3333-4444-555555555555";
// A resident row as select * returns it once pcp_address exists.
const resident = { id: RES, first_name: "Test", last_name: "Resident", pcp_status: "override", pcp_address: null, created_by: "creator@example.com" };

// Recording fake of the base44 alias: Resident.update, SystemAlert
// filter/update/create over an in-memory table, functions.invoke, auth.me.
function fakeClient(alerts = []) {
  const table = alerts.map((a) => ({ ...a }));
  const calls = { residentUpdates: [], alertCreates: [], alertUpdates: [], invokes: [] };
  const matches = (row, q) => Object.entries(q).every(([k, v]) => (v === null ? row[k] == null : row[k] === v));
  return {
    table, calls,
    entities: {
      Resident: { update: vi.fn(async (id, data) => { calls.residentUpdates.push({ id, data }); return { id, ...data }; }) },
      SystemAlert: {
        filter: vi.fn(async (q) => table.filter((r) => matches(r, q)).map((r) => ({ ...r }))),
        update: vi.fn(async (id, data) => { calls.alertUpdates.push({ id, data }); Object.assign(table.find((r) => r.id === id), data); return {}; }),
        create: vi.fn(async (data) => { calls.alertCreates.push(data); table.push({ id: `new${table.length}`, ...data }); return {}; }),
      },
    },
    functions: { invoke: vi.fn((name, args) => { calls.invokes.push({ name, args }); return Promise.resolve({}); }) },
    auth: { me: vi.fn(async () => ({ email: "staff@example.com" })) },
  };
}

// Open alerts a resident might have when switched to Medicare.
const seedAlerts = () => [
  { id: "ov1", context_key: `pcp_override_${RES}`, alert_type: "pcp_override", resolved_at: null },
  { id: "appt1", context_key: `pcp_appt_${RES}`, alert_type: "pcp_appointment_scheduled", resolved_at: null },
  { id: "unk1", context_key: `pcp_unknown_${RES}`, alert_type: "pcp_unknown_at_import", resolved_at: null },
  { id: "ovOther", context_key: `pcp_override_${OTHER}`, alert_type: "pcp_override", resolved_at: null },
];
const isOpen = (c, id) => c.table.find((r) => r.id === id).resolved_at == null;

const WITH_DOCTOR = { current_pcp_name: " Dr. Lee ", current_pcp_phone: "916-555-0100", pcp_address: " 1 Main St " };
const SAVED_WITH_DOCTOR = {
  pcp_status: "medicare_no_pcp", cheema_pcp: false,
  current_pcp_name: "Dr. Lee", current_pcp_phone: "916-555-0100", pcp_address: "1 Main St",
};
const SAVED_NO_DOCTOR = {
  pcp_status: "medicare_no_pcp", cheema_pcp: false,
  current_pcp_name: null, current_pcp_phone: null, pcp_address: null,
};

describe("value and label", () => {
  it("stores medicare_no_pcp and shows 'Medicare - No PCP required'", () => {
    expect(PCP_STATUS_MEDICARE).toBe("medicare_no_pcp");
    expect(PCP_STATUS_LABELS.medicare_no_pcp).toBe("Medicare - No PCP required");
  });
});

describe("activation wizard — resident save (wizardPcpResidentUpdates)", () => {
  it("with a chosen doctor writes status, cheema_pcp=false, name, phone and address", () => {
    expect(wizardPcpResidentUpdates({ pcp_choice: "medicare_no_pcp", ...WITH_DOCTOR }, resident)).toEqual(SAVED_WITH_DOCTOR);
  });

  it("without a doctor writes the status with the doctor fields cleared", () => {
    expect(wizardPcpResidentUpdates({ pcp_choice: "medicare_no_pcp" }, resident)).toEqual(SAVED_NO_DOCTOR);
  });

  it("writes no appointment, bypass or expiry fields even if the draft still holds them", () => {
    const draft = { pcp_choice: "medicare_no_pcp", pcp_appointment_date: "2026-11-01", pcp_override_reason_category: "hospice", pcp_override_expires_at: "2027-01-01", cheema_appt_date: "2026-11-02" };
    expect(wizardPcpResidentUpdates(draft, resident)).toEqual(SAVED_NO_DOCTOR);
  });

  it("leaves pcp_address out only when the column is not on the resident row", () => {
    const { pcp_address: _drop, ...noColumn } = resident;
    const out = wizardPcpResidentUpdates({ pcp_choice: "medicare_no_pcp", ...WITH_DOCTOR }, noColumn);
    expect(out).not.toHaveProperty("pcp_address");
    expect(out.current_pcp_name).toBe("Dr. Lee");
  });

  it("other statuses write what they did before", () => {
    expect(wizardPcpResidentUpdates({ pcp_choice: "cheema", cheema_appt_date: "2026-11-01" }, resident))
      .toEqual({ pcp_status: "cheema", cheema_pcp: true, cheema_appt_date: "2026-11-01", cheema_appt_time: null });
    expect(wizardPcpResidentUpdates({ pcp_choice: "unknown" }, resident)).toEqual({ pcp_status: "unknown" });
  });
});

describe("activation wizard — Next button (pcpStepFieldsOk)", () => {
  it("lets Medicare through with no doctor, and with one", () => {
    expect(pcpStepFieldsOk({ pcp_choice: "medicare_no_pcp" })).toBe(true);
    expect(pcpStepFieldsOk({ pcp_choice: "medicare_no_pcp", ...WITH_DOCTOR })).toBe(true);
  });

  it("still blocks Existing without name/phone and Bypass without a category", () => {
    expect(pcpStepFieldsOk({ pcp_choice: "existing", current_pcp_name: "Dr. A" })).toBe(false);
    expect(pcpStepFieldsOk({ pcp_choice: "override" })).toBe(false);
    expect(pcpStepFieldsOk({ pcp_choice: "override", pcp_override_reason_category: "hospice" })).toBe(true);
  });
});

describe("activation wizard — alerts (fireWizardPcpAlerts)", () => {
  for (const mode of ["new_move_in", "existing_resident_import"]) {
    it(`${mode}: Medicare raises nothing and resolves only this resident's open bypass alert`, async () => {
      const c = fakeClient(seedAlerts());
      await fireWizardPcpAlerts(c, { draft: { pcp_choice: "medicare_no_pcp", activation_mode: mode, ...WITH_DOCTOR }, residentId: RES, resName: "Test Resident" });
      expect(c.calls.invokes).toEqual([]);
      expect(c.calls.alertCreates).toEqual([]);
      expect(c.calls.alertUpdates).toHaveLength(1);
      expect(c.calls.alertUpdates[0].id).toBe("ov1");
      expect(c.calls.alertUpdates[0].data).toEqual({
        resolved_at: expect.any(String),
        resolved_by: "pcp_status_set",
        resolved_notes: "PCP status set to Medicare - No PCP required via activation wizard",
      });
      expect(isOpen(c, "ov1")).toBe(false);
      expect(isOpen(c, "appt1")).toBe(true);
      expect(isOpen(c, "ovOther")).toBe(true);
    });
  }

  it("Bypass still invokes firePCPAlert, Unknown still creates its alert", async () => {
    const c = fakeClient();
    await fireWizardPcpAlerts(c, { draft: { pcp_choice: "override", pcp_override_reason: "x" }, residentId: RES, resName: "T R" });
    expect(c.calls.invokes).toEqual([{ name: "firePCPAlert", args: { pcp_choice: "override", resident_id: RES, res_name: "T R", pcp_override_reason: "x" } }]);
    await fireWizardPcpAlerts(c, { draft: { pcp_choice: "unknown", activation_mode: "existing_resident_import" }, residentId: RES, resName: "T R" });
    expect(c.calls.alertCreates.map((a) => a.context_key)).toEqual([`pcp_unknown_${RES}`]);
  });
});

describe("Edit PCP dialog — save (saveDialogPcp)", () => {
  let c;
  beforeEach(() => { c = fakeClient(seedAlerts()); });

  it("with a chosen doctor writes the doctor and creates no alert", async () => {
    await saveDialogPcp(c, resident, { pcp_status: "medicare_no_pcp", ...WITH_DOCTOR, pcp_appointment_date: "2026-11-01" });
    expect(c.calls.residentUpdates).toEqual([{ id: RES, data: SAVED_WITH_DOCTOR }]);
    expect(c.calls.alertCreates).toEqual([]);
    expect(c.calls.invokes).toEqual([]);
  });

  it("without a doctor writes the status with the doctor fields cleared", async () => {
    await saveDialogPcp(c, resident, { pcp_status: "medicare_no_pcp", current_pcp_name: "", current_pcp_phone: "", pcp_address: "" });
    expect(c.calls.residentUpdates).toEqual([{ id: RES, data: SAVED_NO_DOCTOR }]);
    expect(c.calls.alertCreates).toEqual([]);
  });

  it("resolves this resident's bypass and unknown alerts, nothing else", async () => {
    await saveDialogPcp(c, resident, { pcp_status: "medicare_no_pcp" });
    const byId = Object.fromEntries(c.calls.alertUpdates.map((u) => [u.id, u.data]));
    expect(Object.keys(byId).sort()).toEqual(["ov1", "unk1"]);
    expect(byId.ov1).toEqual({ resolved_at: expect.any(String), resolved_by: "pcp_status_set", resolved_notes: "PCP status changed to Medicare - No PCP required via Edit PCP dialog" });
    expect(isOpen(c, "appt1")).toBe(true);
    expect(isOpen(c, "ovOther")).toBe(true);
  });

  it("switching to Cheema or Existing leaves the bypass alert open (unchanged, see #962)", async () => {
    await saveDialogPcp(c, resident, { pcp_status: "existing", current_pcp_name: "Dr. A", current_pcp_phone: "1" });
    expect(isOpen(c, "ov1")).toBe(true);
    expect(isOpen(c, "unk1")).toBe(false);
  });

  it("other statuses write what they did before", async () => {
    expect(await dialogPcpUpdates(c, resident, { pcp_status: "override", pcp_override_reason_category: "hospice" }))
      .toEqual({
        pcp_status: "override", cheema_pcp: false, pcp_override_reason: null, pcp_override_reason_category: "hospice",
        pcp_override_expires_at: null, pcp_override_by: "staff@example.com", pcp_override_date: expect.any(String), pcp_override_resolved_at: null,
      });
  });
});

describe("resolveOverrideAlertsForMedicare", () => {
  it("never throws, so the save is not blocked", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = { entities: { SystemAlert: { filter: vi.fn().mockRejectedValue(new Error("down")), update: vi.fn() } } };
    await expect(resolveOverrideAlertsForMedicare(client, RES)).resolves.toBeUndefined();
    warn.mockRestore();
  });
});

describe("helpers and displays", () => {
  it("medicarePcpUpdates / medicareChosenDoctor", () => {
    expect(medicarePcpUpdates({ pcp_address: "x" }, { hasAddressColumn: false })).not.toHaveProperty("pcp_address");
    expect(medicareChosenDoctor({ current_pcp_name: " ", current_pcp_phone: null })).toBeNull();
    expect(medicareChosenDoctor({ current_pcp_name: "Dr. Lee" })).toEqual({ name: "Dr. Lee", phone: null, address: null });
  });

  it("intake checklist counts Medicare as done, with or without a doctor", () => {
    for (const r of [{ id: RES, pcp_status: "medicare_no_pcp" }, { id: RES, pcp_status: "medicare_no_pcp", current_pcp_name: "Dr. Lee" }]) {
      const item = computeIntakeChecklist({ resident: r, profiles: [], aliases: [], insurancePolicies: [] }).compliance.items.find((i) => i.key === "pcp");
      expect(item.done).toBe(true);
      expect(item.statusText).toBe("Medicare - No PCP required");
    }
  });

  it("weekly insurance check text", () => {
    expect(crmPcpText({ crm_pcp_status: "medicare_no_pcp", crm_pcp_name: null })).toBe("No PCP needed (Medicare)");
  });
});

describe("Medicare PCP notes (pcp_notes)", () => {
  const form = { current_pcp_name: "", current_pcp_phone: "", pcp_address: "", pcp_notes: "  prior PCP was Dr. Lee  " };

  it("saves the trimmed note when the column exists", () => {
    expect(medicarePcpUpdates(form, { hasNotesColumn: true }).pcp_notes).toBe("prior PCP was Dr. Lee");
  });

  it("saves a blank note as null, so clearing removes it", () => {
    expect(medicarePcpUpdates({ ...form, pcp_notes: "   " }, { hasNotesColumn: true }).pcp_notes).toBeNull();
  });

  it("omits the key when the column is missing", () => {
    expect("pcp_notes" in medicarePcpUpdates(form)).toBe(false);
    expect("pcp_notes" in medicarePcpUpdates(form, { hasNotesColumn: false })).toBe(false);
  });

  it("dialog save writes the note only when the resident row has the column", async () => {
    const pcpForm = { pcp_status: PCP_STATUS_MEDICARE, ...form };
    const withCol = await dialogPcpUpdates(fakeClient(), { ...resident, pcp_notes: null }, pcpForm);
    expect(withCol.pcp_notes).toBe("prior PCP was Dr. Lee");
    const without = await dialogPcpUpdates(fakeClient(), resident, pcpForm);
    expect("pcp_notes" in without).toBe(false);
  });

  it("other statuses never write pcp_notes", async () => {
    for (const s of ["cheema", "existing", "override"]) {
      const u = await dialogPcpUpdates(fakeClient(), { ...resident, pcp_notes: "keep" }, { pcp_status: s, ...form });
      expect("pcp_notes" in u).toBe(false);
    }
  });

  it("wizard builder writes the note for Medicare when the column exists", () => {
    const u = wizardPcpResidentUpdates({ pcp_choice: PCP_STATUS_MEDICARE, ...form }, { ...resident, pcp_notes: null });
    expect(u.pcp_notes).toBe("prior PCP was Dr. Lee");
  });
});
