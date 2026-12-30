import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { CAREGIVER_NAV, CAREGIVER_SECTION_IDS, CARE_HOME_ROLES } from "@/lib/navConfig";

describe("caregiver sidebar (owner decision 2026-11-25)", () => {
  it("offers exactly eight sections (the seventh decided 2026-11-25; "supplies" added 2026-12-30 for caregiver counts, owner request 2026-12-23)", () => {
    expect(CAREGIVER_NAV.map(n => n.id)).toEqual(["overview", "residents", "schedule", "daily", "photos", "todo", "supplies", "training"]);
    expect(CAREGIVER_SECTION_IDS).toEqual(CAREGIVER_NAV.map(n => n.id));
  });
  it.each(["staff", "incidents", "phone", "maintenance", "appointments", "walkthrough", "meals", "forms", "checklists", "reports", "documents"])(
    "does not offer %s", (id) => { expect(CAREGIVER_SECTION_IDS).not.toContain(id); });
  it("applies to caregiver and care_home_staff", () => {
    expect([...CARE_HOME_ROLES].sort()).toEqual(["care_home_staff", "caregiver"]);
  });
  it("the portal sends any other ?section= back to overview for those roles", () => {
    const src = readFileSync("src/pages/CaregiverPortal.jsx", "utf8");
    expect(src).toContain("CARE_HOME_ROLES.has(actualFunctionalRole)");
    expect(src).toContain('!CAREGIVER_SECTION_IDS.includes(requestedSection) ? "overview"');
  });
});
