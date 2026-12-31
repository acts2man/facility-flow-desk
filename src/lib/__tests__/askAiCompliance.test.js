import { describe, it, expect, vi } from "vitest";
import { buildComplianceProposal, normalizeForm, statusForDate } from "../../../supabase/functions/_shared/askAiCompliance.ts";

const res = { id: "r1", name: "Pat Example", home: "Home #4" };
const TODAY = "2026-12-30";

describe("askAiCompliance proposal", () => {
  it("shows date on file and new date", () => {
    const r = buildComplianceProposal({ form: "LIC 602", new_date: "2027-09-01" }, res, { id: "x", expiration_date: "2026-09-01", document_url: null }, TODAY);
    expect(r.proposal.action).toBe("resident_compliance_date");
    expect(r.proposal.lines).toContain("On file now: 09/01/2026");
    expect(r.proposal.lines).toContain("New date: 09/01/2027");
    expect(r.proposal.lines.join(" ")).toMatch(/scanned form is still missing/);
    expect(r.proposal.args).toMatchObject({ form: "lic602", record_id: "x", old_date: "2026-09-01", new_date: "2027-09-01" });
  });
  it("no scan reminder when a document is on file; first record says so", () => {
    const a = buildComplianceProposal({ form: "lic603", new_date: "2027-09-01" }, res, { id: "x", expiration_date: "2026-01-01", document_url: "https://f" }, TODAY);
    expect(a.proposal.lines.join(" ")).not.toMatch(/scanned form/);
    const b = buildComplianceProposal({ form: "lic625", new_date: "2027-09-01" }, res, null, TODAY);
    expect(b.proposal.lines).toContain("On file now: none on file");
    expect(b.proposal.args.record_id).toBeNull();
  });
  it("refuses unknown forms, bad dates and no-ops", () => {
    expect(buildComplianceProposal({ form: "tb", new_date: "2027-09-01" }, res, null, TODAY).error).toMatch(/Which form/);
    expect(buildComplianceProposal({ form: "602", new_date: "soon" }, res, null, TODAY).error).toMatch(/new expiration date/);
    expect(buildComplianceProposal({ form: "602", new_date: "2027-09-01" }, res, { id: "x", expiration_date: "2027-09-01", document_url: null }, TODAY).error).toMatch(/Nothing to change/);
  });
  it("form names and status words match the screen", () => {
    expect(normalizeForm("LIC-625")).toBe("lic625");
    expect(statusForDate("2026-12-01", TODAY)).toBe("expired");
    expect(statusForDate("2027-01-15", TODAY)).toBe("expiring_soon");
    expect(statusForDate("2027-09-01", TODAY)).toBe("active");
  });
});

const store = { rows: [], updates: [], creates: [] };
vi.mock("@/api/base44Client", () => ({
  base44: { entities: new Proxy({}, { get: () => ({
    filter: async () => store.rows,
    update: async (id, p) => { store.updates.push([id, p]); return { id }; },
    create: async (p) => { store.creates.push(p); return { id: "new" }; },
  }) }) },
}));
vi.mock("@/lib/dateLA", () => ({ todayLA: () => "2026-12-30" }));

describe("runComplianceDate", () => {
  it("updates the newest record like Update Date", async () => {
    const { runComplianceDate } = await import("@/lib/askAiComplianceRun");
    store.rows = [{ id: "a", expiration_date: "2026-09-01", created_date: "2025-01-01" }, { id: "b", expiration_date: "2026-10-01", created_date: "2026-01-01" }];
    await runComplianceDate({ resident_id: "r1", form: "lic602", new_date: "2027-09-01", record_id: "b", old_date: "2026-10-01" });
    expect(store.updates).toEqual([["b", { expiration_date: "2027-09-01", status: "active" }]]);
  });
  it("creates the first record, and refuses if the date moved since the card", async () => {
    const { runComplianceDate } = await import("@/lib/askAiComplianceRun");
    store.rows = [];
    await runComplianceDate({ resident_id: "r1", form: "lic603", new_date: "2027-09-01", record_id: null, old_date: null });
    expect(store.creates[0]).toMatchObject({ resident_id: "r1", status: "active" });
    store.rows = [{ id: "z", expiration_date: "2026-11-11" }];
    await expect(runComplianceDate({ resident_id: "r1", form: "lic603", new_date: "2027-09-01", record_id: "z", old_date: "2026-10-10" })).rejects.toThrow(/changed since/);
  });
});
