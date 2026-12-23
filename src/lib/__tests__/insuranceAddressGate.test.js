import { describe, it, expect } from "vitest";
import { canVerifyInsuranceAddress, insuranceAddressSavedByLabel } from "@/lib/permissions";

describe("canVerifyInsuranceAddress", () => {
  it("allows the listed primary roles, including executives", () => {
    for (const r of ["resident_services_coordinator", "accounting_manager", "home_admin", "executive_director", "app_manager"]) {
      expect(canVerifyInsuranceAddress(r, "user")).toBe(true);
    }
  });
  it("allows a Team Lead holding Resident Services as an additional role", () => {
    expect(canVerifyInsuranceAddress("compliance_manager", "user", ["resident_services_coordinator", "placement_agent"])).toBe(true);
  });
  it("refuses others", () => {
    expect(canVerifyInsuranceAddress("compliance_manager", "user", [])).toBe(false);
    expect(canVerifyInsuranceAddress("caregiver", "user")).toBe(false);
  });
});

describe("insuranceAddressSavedByLabel", () => {
  it("records Leadership for executives, the name for others", () => {
    expect(insuranceAddressSavedByLabel("executive_director", "admin", "X Y")).toBe("Leadership");
    expect(insuranceAddressSavedByLabel("app_manager", "admin", "X Y")).toBe("Leadership");
    expect(insuranceAddressSavedByLabel("resident_services_coordinator", "user", "Julie V")).toBe("Julie V");
  });
});
