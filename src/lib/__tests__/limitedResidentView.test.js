import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { canAccess } from "@/lib/permissions";
import {
  isLimitedResidentViewer, limitedResidentAccess, residentHomeId, limitedTabOrDefault, LIMITED_RESIDENT_TABS,
} from "@/lib/limitedResidentView";

// comments are stripped so a comment naming a forbidden feature is not mistaken for the feature
const view = readFileSync("src/components/residents/LimitedResidentView.jsx", "utf8").split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
const page = readFileSync("src/pages/ResidentDetail.jsx", "utf8");

describe("route", () => {
  it.each(["caregiver", "care_home_staff", "care_home_admin", "home_admin"])("%s can open a resident profile route", (r) => {
    expect(canAccess(r, "user", "/residents/abc-123")).toBe(true);
  });
  it.each(["caregiver", "home_admin"])("%s still cannot open the directory, face sheet or finance pages", (r) => {
    for (const p of ["/residents", "/residents/abc/face-sheet", "/billing-profiles", "/receipts-review", "/bank-import"]) {
      expect(canAccess(r, "user", p)).toBe(false);
    }
  });
  it("home_director and it_department are unchanged (no new resident route)", () => {
    expect(canAccess("it_department", "user", "/residents/abc")).toBe(false);
  });
});

describe("who gets the limited view", () => {
  it("caregiver-type seats do", () => {
    for (const r of ["caregiver", "care_home_staff", "care_home_admin", "home_admin"]) expect(isLimitedResidentViewer(r, "user")).toBe(true);
  });
  it("full-access roles and platform admin do not", () => {
    for (const r of ["app_manager", "executive_director", "office_manager", "compliance_manager", "accounting_manager", "home_director"]) {
      expect(isLimitedResidentViewer(r, "user")).toBe(false);
    }
    expect(isLimitedResidentViewer("caregiver", "admin")).toBe(false);
  });
  it("a home admin who holds the Residents tab grant keeps the full profile", () => {
    expect(isLimitedResidentViewer("home_admin", "user", [], ["Residents"])).toBe(false);
  });
});

describe("tabs", () => {
  it("exactly the seven care tabs", () => {
    expect([...LIMITED_RESIDENT_TABS].sort()).toEqual(["alerts", "assessments", "contacts", "mar", "notes", "tasks", "transportation"]);
  });
  it.each(["billing", "income", "insurance", "documents", "compliance", "communications", "history", "nope"])("?tab=%s falls back to notes", (t) => {
    expect(limitedTabOrDefault(t)).toBe("notes");
  });
  it("the component imports no billing / income / insurance / document / compliance tab", () => {
    for (const bad of ["ResidentBillingTab", "IncomeTab", "InsuranceTab", "ResidentDocumentsTab", "ComplianceTab", "ResidentCommunicationsTab", "BillingProfile", "Invoice"]) {
      expect(view.includes(bad)).toBe(false);
    }
  });
  it("offers none of the action buttons", () => {
    for (const bad of ["Transfer", "Discharge", "Place on Hold", "Reactivate", "Face Sheet", "Trash2", "Pencil", "Change Photo"]) {
      expect(view.includes(bad)).toBe(false);
    }
  });
  it("writes only a care note", () => {
    expect(view).toContain('note_type: "care"');
    expect(view.match(/note_type/g).length).toBe(1);
  });
  it("ResidentDetail renders the limited view only for limited viewers", () => {
    expect(page).toContain("isLimitedResidentViewer(functionalRole, user?.role, additionalRoles, tabAccess)");
    expect(page).toContain("<LimitedResidentView />");
  });
});

describe("own home and current residents", () => {
  const bedMap = { b1: { room_id: "r1" }, b2: { room_id: "r2" } };
  const roomMap = { r1: { facility_id: "H1" }, r2: { facility_id: "H2" } };
  it("home = active assignment's home, else the latest assignment's", () => {
    expect(residentHomeId([{ status: "active", bed_id: "b1" }], bedMap, roomMap)).toBe("H1");
    expect(residentHomeId([
      { status: "ended", bed_id: "b1", start_date: "2025-01-01" },
      { status: "ended", bed_id: "b2", start_date: "2026-01-01" },
    ], bedMap, roomMap)).toBe("H2");
    expect(residentHomeId([], bedMap, roomMap)).toBe(null);
  });
  const ok = (o) => limitedResidentAccess({ functionalRole: "caregiver", resident: { status: "active" }, homeId: "H1", allowedFacilityIds: ["H1"], ...o });
  it("own home + current resident is allowed", () => { expect(ok({}).ok).toBe(true); });
  it("another home is refused", () => { expect(ok({ allowedFacilityIds: ["H9"] })).toEqual({ ok: false, reason: "other_home" }); });
  it("no assigned homes is refused", () => { expect(ok({ allowedFacilityIds: [] }).ok).toBe(false); expect(ok({ allowedFacilityIds: null }).ok).toBe(false); });
  it("unplaced resident is refused", () => { expect(ok({ homeId: null })).toEqual({ ok: false, reason: "no_home" }); });
  it("caregiver and care-home staff cannot open a former resident; admin seats can (own home)", () => {
    for (const r of ["caregiver", "care_home_staff"]) {
      expect(ok({ functionalRole: r, resident: { status: "discharged" } })).toEqual({ ok: false, reason: "former_resident" });
    }
    for (const r of ["home_admin", "care_home_admin"]) {
      expect(ok({ functionalRole: r, resident: { status: "discharged" } }).ok).toBe(true);
    }
    expect(ok({ functionalRole: "home_admin", resident: { status: "discharged" }, allowedFacilityIds: ["H9"] }).ok).toBe(false);
  });
});
