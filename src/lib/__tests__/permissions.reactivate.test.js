import { describe, it, expect } from "vitest";
import { canReactivateResident } from "@/lib/permissions";

// canReactivateResident gates the Resident Reactivation wizard entry point.
// It must mirror the server-side gate on the reactivate_resident RPC:
// admins + resident services only. The client predicate is permissive across
// BOTH the functional-role signal and the coarse department fields, since a
// user may be marked resident_services by department OR by functional role.
describe("canReactivateResident — admins + resident services", () => {
  it("INCLUDES app_manager (the resolved admin functional role)", () => {
    expect(canReactivateResident("app_manager", "user")).toBe(true);
  });

  it("INCLUDES resident_services_coordinator", () => {
    expect(canReactivateResident("resident_services_coordinator", "user")).toBe(true);
  });

  it("INCLUDES platform admin with no functional role", () => {
    expect(canReactivateResident(null, "admin")).toBe(true);
  });

  it("INCLUDES a user flagged is_admin on the user object", () => {
    expect(canReactivateResident(null, "user", { is_admin: true })).toBe(true);
  });

  it("INCLUDES a user whose department is 'resident_services'", () => {
    expect(canReactivateResident(null, "user", { department: "resident_services" })).toBe(true);
  });

  it("INCLUDES a user whose department is 'admin'", () => {
    expect(canReactivateResident(null, "user", { department: "admin" })).toBe(true);
  });

  it("INCLUDES a user whose departments array contains 'resident_services'", () => {
    expect(canReactivateResident(null, "user", { departments: ["billing", "resident_services"] })).toBe(true);
  });

  it("EXCLUDES a bare platform user with no role or department", () => {
    expect(canReactivateResident(null, "user")).toBe(false);
    expect(canReactivateResident(null, "user", { department: "billing" })).toBe(false);
  });

  it("EXCLUDES accounting_manager without a qualifying department", () => {
    expect(canReactivateResident("accounting_manager", "user")).toBe(false);
  });

  it("EXCLUDES caregiver / placement_agent", () => {
    expect(canReactivateResident("caregiver", "user")).toBe(false);
    expect(canReactivateResident("placement_agent", "user")).toBe(false);
  });
});
