import { describe, expect, it } from "vitest";
import { canAccess } from "@/lib/permissions";
import { buildNavGroups } from "@/lib/navConfig";

const ROUTE = "/ai-developer";
const ROLES = [
  "app_manager", "executive_director", "office_manager", "compliance_manager",
  "it_department", "accounting_manager", "resident_services_coordinator",
  "placement_agent", "home_director", "home_admin", "caregiver", null,
];

function navCount(role, platformRole, grants = []) {
  return buildNavGroups(role, platformRole, [], grants)
    .flatMap((group) => group.items)
    .filter((item) => item.path === ROUTE).length;
}

describe("AI Developer platform-administrator restriction", () => {
  it("rejects every non-admin, including powerful functional roles", () => {
    for (const role of ROLES) {
      expect(canAccess(role, "user", ROUTE), role ?? "null").toBe(false);
      expect(canAccess(role, null, ROUTE), role ?? "null").toBe(false);
    }
  });

  it("cannot be opened using tab grants or additional roles", () => {
    for (const role of ROLES) {
      expect(canAccess(role, "user", ROUTE, ["app_manager"], ["System", "Security", "System Settings"]), role ?? "null").toBe(false);
      expect(navCount(role, "user", ["System", "Security", "System Settings"]), role ?? "null").toBe(0);
    }
  });

  it("allows only platform admins to open the route", () => {
    for (const role of ROLES) {
      expect(canAccess(role, "admin", ROUTE), role ?? "null").toBe(true);
    }
  });

  it("shows one sidebar entry for admins with the standard nav", () => {
    for (const role of ROLES) {
      expect(navCount(role, "admin"), role ?? "null").toBe(role === "it_department" ? 0 : 1);
    }
  });
});
