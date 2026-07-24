import { describe, it, expect } from "vitest";
import { canSetDoNotRehire } from "@/lib/permissions";

// canSetDoNotRehire gates BOTH setting and clearing the permanent DO NOT REHIRE
// flag on a staff member. It is a deliberately narrow, high-trust tier:
// Executive Director, Office Manager, and app_manager (the Owner) only. Home
// Directors and Team Leads (compliance_manager) manage staff day to day but must
// NOT be able to clear the flag — that is the entire point of the feature.
describe("canSetDoNotRehire — set/clear the permanent flag", () => {
  it("INCLUDES executive_director", () => {
    expect(canSetDoNotRehire("executive_director", "user")).toBe(true);
  });

  it("INCLUDES office_manager", () => {
    expect(canSetDoNotRehire("office_manager", "user")).toBe(true);
  });

  it("INCLUDES app_manager (the Owner, always granted)", () => {
    expect(canSetDoNotRehire("app_manager", "user")).toBe(true);
  });

  it("INCLUDES platform admin with no functional role", () => {
    expect(canSetDoNotRehire(null, "admin")).toBe(true);
  });

  it("EXCLUDES home_director — must not be able to clear the flag", () => {
    expect(canSetDoNotRehire("home_director", "user")).toBe(false);
  });

  it("EXCLUDES home_admin", () => {
    expect(canSetDoNotRehire("home_admin", "user")).toBe(false);
  });

  it("EXCLUDES compliance_manager (Team Lead)", () => {
    expect(canSetDoNotRehire("compliance_manager", "user")).toBe(false);
  });

  it("EXCLUDES accounting_manager and resident_services_coordinator", () => {
    expect(canSetDoNotRehire("accounting_manager", "user")).toBe(false);
    expect(canSetDoNotRehire("resident_services_coordinator", "user")).toBe(false);
  });

  it("EXCLUDES caregiver / placement_agent", () => {
    expect(canSetDoNotRehire("caregiver", "user")).toBe(false);
    expect(canSetDoNotRehire("placement_agent", "user")).toBe(false);
  });

  it("EXCLUDES a bare platform user with no role", () => {
    expect(canSetDoNotRehire(null, "user")).toBe(false);
  });
});
