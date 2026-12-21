import { describe, it, expect } from "vitest";
import { ALL_NAV_ITEMS, SECURITY_NAV_ITEMS, IT_COMMUNICATIONS_NAV_ITEMS, navHardGate, buildNavGroups } from "@/lib/navConfig";
import { SEARCHABLE_PAGES, bestScore } from "@/lib/searchablePages";
import { canAccess } from "@/lib/permissions";

// Mirrors the pages block of useGlobalSearch.
function searchPages(q, functionalRole, platformRole = "user", additionalRoles = [], tabAccess = []) {
  return SEARCHABLE_PAGES.filter((p) => {
    const base = p.path.split("?")[0];
    if (!canAccess(functionalRole, platformRole, base, additionalRoles, tabAccess)) return false;
    if (navHardGate(base, functionalRole, platformRole, additionalRoles) === false) return false;
    return bestScore(q, [p.label, p.section, ...(p.keywords || [])]) > 0;
  }).map((p) => p.path);
}

describe("global search pages", () => {
  it("every sidebar page is searchable (derived from the nav config)", () => {
    const have = new Set(SEARCHABLE_PAGES.map((p) => p.path.toLowerCase()));
    const missing = [...ALL_NAV_ITEMS, ...SECURITY_NAV_ITEMS, ...IT_COMMUNICATIONS_NAV_ITEMS]
      .filter((i) => !have.has(i.path.toLowerCase()))
      .map((i) => i.path);
    expect(missing).toEqual([]);
  });

  it("has no duplicate paths", () => {
    const paths = SEARCHABLE_PAGES.map((p) => p.path.toLowerCase());
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("finds Check Deposits for 'check depo' for the four seats (primary or backup role)", () => {
    for (const role of ["accounting_manager", "office_manager", "executive_director", "app_manager"]) {
      expect(searchPages("check depo", role)).toContain("/check-deposits");
    }
    expect(searchPages("check depo", "caregiver", "user", ["accounting_manager"])).toContain("/check-deposits");
  });

  it("does not offer Check Deposits to other seats", () => {
    for (const role of ["placement_agent", "home_director", "compliance_manager", "caregiver", "resident_services_coordinator"]) {
      expect(searchPages("check depo", role)).not.toContain("/check-deposits");
    }
  });

  it("search and sidebar agree on every hard-gated page for every seat", () => {
    const roles = ["app_manager", "executive_director", "office_manager", "accounting_manager", "resident_services_coordinator",
      "placement_agent", "home_director", "compliance_manager", "caregiver", "home_admin"];
    for (const role of roles) {
      const sidebar = new Set(buildNavGroups(role, "user", [], []).flatMap((g) => g.items.map((i) => i.path)));
      for (const item of ALL_NAV_ITEMS) {
        if (navHardGate(item.path, role, "user", []) === true) {
          expect(sidebar.has(item.path) || !canAccess(role, "user", item.path, [], [])).toBe(true);
        }
        if (navHardGate(item.path, role, "user", []) === false) expect(sidebar.has(item.path)).toBe(false);
      }
    }
  });
});
