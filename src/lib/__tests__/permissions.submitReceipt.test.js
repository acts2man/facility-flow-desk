import { describe, it, expect } from "vitest";
import { canAccess } from "@/lib/permissions";

// The receipt upload link is opened by whoever holds the card, not only by
// finance. The route must not show them "Access Denied". Finance PAGES stay
// closed: only this one link opens.

const EVERY_ROLE = [
  "caregiver",
  "care_home_staff",
  "care_home_admin",
  "home_admin",
  "home_director",
  "executive_director",
  "office_manager",
  "compliance_manager",
  "accounting_manager",
  "resident_services_coordinator",
  "placement_agent",
  "app_manager",
  "it_department",
];
const LINK = "/submit-receipt/52afdb71-a16c-49a1-a8ae-38cfd310f13e";

describe("canAccess('/submit-receipt/:token')", () => {
  it("opens the receipt link to every functional role", () => {
    for (const role of EVERY_ROLE) {
      expect(canAccess(role, "user", LINK), role).toBe(true);
    }
  });

  it("opens it with no functional role, and with additional roles", () => {
    expect(canAccess(null, "user", LINK)).toBe(true);
    expect(canAccess("caregiver", "user", LINK, ["home_admin"])).toBe(true);
  });

  it("needs a token segment: the bare path is not opened by this rule", () => {
    expect(canAccess("caregiver", "user", "/submit-receipt/")).toBe(false);
    expect(canAccess("caregiver", "user", "/submit-receipt")).toBe(false);
  });

  it("does not open any finance page to a caregiver or Home Director", () => {
    for (const role of ["caregiver", "home_director", "home_admin"]) {
      for (const path of ["/receipts-review", "/cardholders", "/bank-import", "/finance-dashboard", "/bank-accounts"]) {
        expect(canAccess(role, "user", path), `${role} ${path}`).toBe(false);
      }
    }
  });
});
