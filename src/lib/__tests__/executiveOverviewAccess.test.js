import { describe, it, expect } from "vitest";
import { canAccess, EXECUTIVE_OVERVIEW_PATH } from "@/lib/permissions";
import { buildNavGroups } from "@/lib/navConfig";
import { AVAILABLE_TABS } from "@/lib/tabAccessConfig";

// Owner decision 2026-10-09: a Team Lead (compliance_manager) must not open
// /executive-overview. Exactly that seat is removed; nobody else changes.
const P = EXECUTIVE_OVERVIEW_PATH;
const TOKENS = [...AVAILABLE_TABS];

describe("/executive-overview", () => {
  it("is refused to compliance_manager with any tab_access, platform role or extra role", () => {
    for (const plat of ["user", "admin"]) {
      expect(canAccess("compliance_manager", plat, P, [], [])).toBe(false);
      expect(canAccess("compliance_manager", plat, P, ["accounting_manager"], TOKENS)).toBe(false);
      expect(canAccess("compliance_manager", plat, "/Executive-Overview/", [], TOKENS)).toBe(false);
    }
  });
  it("is not in a Team Lead sidebar even with the Reports token", () => {
    const paths = buildNavGroups("compliance_manager", "user", [], ["Reports", ...TOKENS]).flatMap((g) => g.items.map((i) => i.path));
    expect(paths).not.toContain(P);
  });
  it("stays open to the seats that had it", () => {
    for (const role of ["executive_director", "app_manager", "office_manager", "accounting_manager", "resident_services_coordinator"]) {
      expect(canAccess(role, "user", P, [], []), role).toBe(true);
    }
    // ...and to any other seat holding the Reports tab_access grant.
    expect(canAccess("placement_agent", "user", P, [], ["Reports"])).toBe(true);
    expect(canAccess("placement_agent", "user", P, [], [])).toBe(false);
  });
});
