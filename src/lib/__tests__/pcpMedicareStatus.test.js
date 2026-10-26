// "Medicare - No PCP required" (resident.pcp_status = 'medicare_no_pcp').
// Pins: the saved fields with and without a chosen doctor, that no alert or task
// is raised for it (client save paths and the two database functions that raise
// PCP alerts), that a stale bypass alert is closed on the switch, and the labels.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  PCP_STATUS_MEDICARE, PCP_STATUS_LABELS, medicarePcpUpdates, medicareChosenDoctor,
  resolveOverrideAlertsForMedicare,
} from "@/lib/pcpStatus";
import { computeIntakeChecklist } from "@/lib/computeIntakeChecklist";
import { crmPcpText } from "@/lib/weeklyInsuranceCheck";

const read = (p) => fs.readFileSync(path.resolve(process.cwd(), p), "utf8");
const RES = "9ed17829-c287-4ec0-9f58-4b3add70c02a";

describe("medicare_no_pcp value and label", () => {
  it("stores medicare_no_pcp and shows 'Medicare - No PCP required'", () => {
    expect(PCP_STATUS_MEDICARE).toBe("medicare_no_pcp");
    expect(PCP_STATUS_LABELS.medicare_no_pcp).toBe("Medicare - No PCP required");
  });
});

describe("saving Medicare", () => {
  it("with a chosen doctor writes name, phone and address (trimmed)", () => {
    expect(medicarePcpUpdates({ current_pcp_name: " Dr. Lee ", current_pcp_phone: "916-555-0100", pcp_address: " 1 Main St " }))
      .toEqual({
        pcp_status: "medicare_no_pcp", cheema_pcp: false,
        current_pcp_name: "Dr. Lee", current_pcp_phone: "916-555-0100", pcp_address: "1 Main St",
      });
  });

  it("without a doctor saves the status with the doctor fields empty (nothing required)", () => {
    expect(medicarePcpUpdates({ current_pcp_name: "  ", current_pcp_phone: "", pcp_address: undefined }))
      .toEqual({
        pcp_status: "medicare_no_pcp", cheema_pcp: false,
        current_pcp_name: null, current_pcp_phone: null, pcp_address: null,
      });
    expect(medicarePcpUpdates({})).toMatchObject({ pcp_status: "medicare_no_pcp" });
  });

  it("never writes appointment, bypass or expiration fields", () => {
    const keys = Object.keys(medicarePcpUpdates({ current_pcp_name: "Dr. Lee" }));
    for (const k of keys) expect(k).not.toMatch(/appointment|appt|override|expires/);
  });

  it("leaves pcp_address out when the column is not there yet", () => {
    expect(medicarePcpUpdates({ pcp_address: "x" }, { hasAddressColumn: false })).not.toHaveProperty("pcp_address");
  });

  it("chosen doctor is null when none was entered", () => {
    expect(medicareChosenDoctor({ current_pcp_name: " ", current_pcp_phone: null })).toBeNull();
    expect(medicareChosenDoctor({ current_pcp_name: "Dr. Lee" })).toEqual({ name: "Dr. Lee", phone: null, address: null });
  });
});

describe("no alerts or tasks for Medicare", () => {
  const wizard = read("src/pages/ActivationWizard.jsx");
  const section = read("src/components/residents/PCPSection.jsx");

  const medicareBranch = (src, marker) => {
    const start = src.indexOf(marker);
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("} else if", start + marker.length);
    return src.slice(start, end);
  };

  it("the wizard's Medicare alert branch calls no alert/task creator, only the bypass-alert close", () => {
    const branch = medicareBranch(wizard, "} else if (draft?.pcp_choice === PCP_STATUS_MEDICARE) {\n        // No alert");
    expect(branch).toContain("resolveOverrideAlertsForMedicare(");
    expect(branch).not.toMatch(/firePCPAlert|SystemAlert\.create|Task\.create|functions\.invoke/);
  });

  it("the wizard only invokes firePCPAlert for override, or cheema/existing on a new move-in", () => {
    const calls = [...wizard.matchAll(/if \(draft\?\.pcp_choice === "override"\) \{\s*base44\.functions\.invoke\('firePCPAlert'/g)];
    expect(calls).toHaveLength(1);
    expect(wizard).toContain(`} else if (!isExistingImport && (draft?.pcp_choice === "cheema" || draft?.pcp_choice === "existing")) {`);
    expect(wizard.match(/invoke\('firePCPAlert'/g)).toHaveLength(2);
  });

  it("the Edit PCP dialog creates no alert or task", () => {
    expect(section).not.toMatch(/invoke\('firePCPAlert'|SystemAlert\.create\(|Task\.create\(|functions\.invoke\(/);
  });

  it("fire_pcp_alert's else-branch would raise an appointment alert, so it must never be called for Medicare", () => {
    const sql = read("supabase/functions-snapshot/fire_pcp_alert.sql");
    expect(sql).toMatch(/if p_pcp_choice = 'override' then/);
    expect(sql).toMatch(/else\s+v_alert_type\s+:= 'pcp_appointment_scheduled'/);
  });

  it("sync_motivecare_prep_alerts reads an appointment date only for cheema / existing", () => {
    const sql = read("supabase/functions-snapshot/sync_motivecare_prep_alerts.sql");
    const cases = sql.match(/case when r\.pcp_status='cheema'[\s\S]*?else null end/g);
    expect(cases).toHaveLength(2);
    for (const c of cases) {
      expect(c).toMatch(/when r\.pcp_status='existing' then nullif\(trim\(r\.pcp_appointment_date::text\),''\)/);
      expect(c).not.toMatch(/current_pcp_name|medicare/);
    }
  });
});

describe("closing a stale bypass alert on the switch", () => {
  it("resolves open pcp_override_<id> alerts and nothing else", async () => {
    const filter = vi.fn().mockResolvedValue([{ id: "a1" }, { id: "a2" }]);
    const update = vi.fn().mockResolvedValue({});
    const create = vi.fn();
    await resolveOverrideAlertsForMedicare({ entities: { SystemAlert: { filter, update, create } } }, RES, "n");
    expect(filter).toHaveBeenCalledWith({ context_key: `pcp_override_${RES}`, resolved_at: null });
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[0][1]).toMatchObject({ resolved_by: "pcp_status_set", resolved_notes: "n" });
    expect(create).not.toHaveBeenCalled();
  });

  it("never throws, so the save is not blocked", async () => {
    const filter = vi.fn().mockRejectedValue(new Error("down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(resolveOverrideAlertsForMedicare({ entities: { SystemAlert: { filter, update: vi.fn() } } }, RES)).resolves.toBeUndefined();
    warn.mockRestore();
  });

  it("is called only for the Medicare status in the Edit PCP dialog", () => {
    const section = read("src/components/residents/PCPSection.jsx");
    const i = section.indexOf("await resolveOverrideAlertsForMedicare(");
    expect(section.slice(i - 200, i)).toContain("if (pcpForm.pcp_status === PCP_STATUS_MEDICARE) {");
    expect(section.match(/resolveOverrideAlertsForMedicare\(/g)).toHaveLength(1);
  });
});

describe("where Medicare is displayed", () => {
  const track = (resident) => computeIntakeChecklist({ resident, profiles: [], aliases: [], insurancePolicies: [] });
  const pcpItem = (t) => t.compliance.items.find((i) => i.key === "pcp");

  it("intake checklist counts it as done, with or without a doctor", () => {
    for (const r of [{ id: RES, pcp_status: "medicare_no_pcp" }, { id: RES, pcp_status: "medicare_no_pcp", current_pcp_name: "Dr. Lee" }]) {
      const item = pcpItem(track(r));
      expect(item.done).toBe(true);
      expect(item.statusText).toBe("Medicare - No PCP required");
    }
  });

  it("weekly insurance check shows 'No PCP needed (Medicare)' when no doctor name comes back", () => {
    expect(crmPcpText({ crm_pcp_status: "medicare_no_pcp", crm_pcp_name: null })).toBe("No PCP needed (Medicare)");
  });

  it("both wizard option lists and the Edit PCP dialog offer it", () => {
    const steps = read("src/components/activation/ActivationSteps.jsx");
    const opt = "{ value: PCP_STATUS_MEDICARE, label: PCP_STATUS_LABELS[PCP_STATUS_MEDICARE] }";
    const newList = steps.slice(steps.indexOf("const NEW_MOVE_IN_OPTIONS"), steps.indexOf("const EXISTING_IMPORT_OPTIONS"));
    const importList = steps.slice(steps.indexOf("const EXISTING_IMPORT_OPTIONS"), steps.indexOf("const options = isExistingImport"));
    expect(newList).toContain(opt);
    expect(importList).toContain(opt);
    expect(read("src/components/residents/PCPSection.jsx")).toContain(opt);
  });

  it("the wizard's Medicare section has no appointment date and no required field", () => {
    const steps = read("src/components/activation/ActivationSteps.jsx");
    const start = steps.indexOf("{draft?.pcp_choice === PCP_STATUS_MEDICARE && (");
    const block = steps.slice(start, steps.indexOf("{/* Unknown branch", start));
    expect(block).toContain("Chosen doctor (optional)");
    expect(block).not.toMatch(/appointment|ValidatedDateInput|Required|text-destructive/i);
  });
});
