// The phone top bar's Alerts bell links to /alerts. It must show only for a seat
// that may open that page; a placement agent saw ~250 company-wide alerts and got
// "Access Denied" on tap (2026-12-28).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccess } from "@/lib/permissions";

const src = fs.readFileSync(path.resolve(__dirname, "../../components/mobile/MobileTopBar.jsx"), "utf8");

describe("phone Alerts bell", () => {
  it("is gated on the same route check the router makes", () => {
    expect(src).toMatch(/canAccess\(functionalRole, user\?\.role, "\/alerts", additionalRoles, tabAccess\)/);
    expect(src).toMatch(/\{showBell && \(/);
  });

  it("is hidden for seats that cannot open /alerts", () => {
    for (const role of ["placement_agent", "home_director", "caregiver"]) {
      expect(canAccess(role, "user", "/alerts", [], [])).toBe(false);
    }
  });

  it("still shows for seats that can open /alerts", () => {
    for (const role of ["executive_director", "app_manager", "office_manager", "accounting_manager", "resident_services_coordinator"]) {
      expect(canAccess(role, "user", "/alerts", [], [])).toBe(true);
    }
  });
});
