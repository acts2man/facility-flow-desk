import { describe, it, expect } from "vitest";
import { canConvertToResident, canAccess } from "@/lib/permissions";

// canConvertToResident must mirror /activation/:residentId route access exactly:
// convert-to-resident redirects straight into the activation wizard, so anyone
// who cannot reach that route must not be able to start a conversion.
describe("canConvertToResident — aligned with /activation/:residentId access", () => {
  const probe = (fnRole, platformRole, additionalRoles = [], tabAccess = []) =>
    canAccess(fnRole, platformRole, "/activation/probe-resident", additionalRoles, tabAccess);

  it("EXCLUDES placement_agent (its terminal action is Record Decision, not convert)", () => {
    expect(canConvertToResident("placement_agent", "user")).toBe(false);
  });

  it("EXCLUDES accounting_manager (not in the activation route allow-list)", () => {
    expect(canConvertToResident("accounting_manager", "user")).toBe(false);
  });

  it("INCLUDES resident_services_coordinator", () => {
    expect(canConvertToResident("resident_services_coordinator", "user")).toBe(true);
  });

  it("INCLUDES blanket-grant roles", () => {
    for (const role of ["app_manager", "executive_director", "office_manager", "compliance_manager"]) {
      expect(canConvertToResident(role, "user")).toBe(true);
    }
  });

  it("INCLUDES platform admin with no functional role", () => {
    expect(canConvertToResident(null, "admin")).toBe(true);
  });

  it("EXCLUDES a bare platform user with no functional role", () => {
    expect(canConvertToResident(null, "user")).toBe(false);
  });

  it("INCLUDES any user whose tab_access grants the Placement tab", () => {
    expect(canConvertToResident("placement_agent", "user", [], ["Placement"])).toBe(true);
  });

  it("result is identical to the /activation/:residentId route check across roles", () => {
    const roles = [
      "placement_agent", "accounting_manager", "resident_services_coordinator",
      "app_manager", "executive_director", "office_manager", "compliance_manager",
      "caregiver", "home_admin", "home_director", "it_department", null,
    ];
    for (const role of roles) {
      for (const platformRole of ["user", "admin"]) {
        expect(canConvertToResident(role, platformRole)).toBe(probe(role, platformRole));
      }
    }
  });
});
