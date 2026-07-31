import { describe, it, expect } from "vitest";
import {
  SYSTEM_ROLES,
  NON_ASSIGNABLE_ROLES,
  buildRoleByEmail,
  resolveUserRole,
  isSystemUser,
  isAssignable,
  makeUserVisibility,
} from "@/lib/userVisibility";

// ── Fixtures mirroring the real accounts named in the task ───────────────────
const APP_MANAGER = { id: "u-troy", email: "troy@reputationguardians.net", full_name: "Troy Johnson" };
const IT = { id: "u-deondre", email: "dredupree92@gmail.com", full_name: "Deondre Dupree" };
const CAREGIVER = { id: "u-serenity", email: "loveandserenity16@gmail.com", full_name: "Serenity" };
const COORDINATOR = { id: "u-coord", email: "coord@example.com", full_name: "Casey Coordinator" };
const NO_FA = { id: "u-new", email: "newhire@example.com", full_name: "New Hire" };

// functional_assignment rows. Note the deliberate CASING mismatch on the IT row
// (mixed-case user_email vs. lower-case profile email) to prove the join is
// case-insensitive.
const ASSIGNMENTS = [
  { user_email: "troy@reputationguardians.net", assigned_role: "app_manager" },
  { user_email: "DreDupree92@Gmail.com", assigned_role: "it_department" },
  { user_email: "loveandserenity16@gmail.com", assigned_role: "caregiver" },
  { user_email: "coord@example.com", assigned_role: "placement_coordinator" },
  // NO_FA intentionally has no row.
];

describe("role constants", () => {
  it("system roles are app_manager + it_department", () => {
    expect(SYSTEM_ROLES).toEqual(["app_manager", "it_department"]);
  });
  it("non-assignable roles add caregiver to the system roles", () => {
    expect(NON_ASSIGNABLE_ROLES).toEqual(["app_manager", "it_department", "caregiver"]);
  });
});

describe("buildRoleByEmail / resolveUserRole (case-insensitive join)", () => {
  it("keys the map by lower-cased email", () => {
    const map = buildRoleByEmail(ASSIGNMENTS);
    expect(map["dredupree92@gmail.com"]).toBe("it_department");
  });
  it("resolves a role regardless of email casing on either side", () => {
    expect(resolveUserRole(IT, ASSIGNMENTS)).toBe("it_department");
    expect(resolveUserRole({ email: "TROY@ReputationGuardians.net" }, ASSIGNMENTS)).toBe("app_manager");
  });
  it("returns null for a profile with no functional_assignment row", () => {
    expect(resolveUserRole(NO_FA, ASSIGNMENTS)).toBeNull();
  });
  it("returns null for a profile with no email", () => {
    expect(resolveUserRole({ id: "x" }, ASSIGNMENTS)).toBeNull();
  });
  it("accepts a pre-built role map as the source", () => {
    const map = buildRoleByEmail(ASSIGNMENTS);
    expect(resolveUserRole(CAREGIVER, map)).toBe("caregiver");
  });
});

describe("isSystemUser — hides app builder + IT everywhere", () => {
  it("hides app_manager", () => {
    expect(isSystemUser(APP_MANAGER, ASSIGNMENTS)).toBe(true);
  });
  it("hides it_department (via case-insensitive join)", () => {
    expect(isSystemUser(IT, ASSIGNMENTS)).toBe(true);
  });
  it("does NOT treat a caregiver as a system user", () => {
    expect(isSystemUser(CAREGIVER, ASSIGNMENTS)).toBe(false);
  });
  it("does NOT treat an operator as a system user", () => {
    expect(isSystemUser(COORDINATOR, ASSIGNMENTS)).toBe(false);
  });
  it("fails open — a profile with no functional_assignment row is not a system user", () => {
    expect(isSystemUser(NO_FA, ASSIGNMENTS)).toBe(false);
  });
});

describe("isAssignable — task assignee / reviewer / escalation", () => {
  it("excludes app_manager", () => {
    expect(isAssignable(APP_MANAGER, ASSIGNMENTS)).toBe(false);
  });
  it("excludes it_department", () => {
    expect(isAssignable(IT, ASSIGNMENTS)).toBe(false);
  });
  it("excludes caregivers", () => {
    expect(isAssignable(CAREGIVER, ASSIGNMENTS)).toBe(false);
  });
  it("includes back-office operators", () => {
    expect(isAssignable(COORDINATOR, ASSIGNMENTS)).toBe(true);
  });
  it("fails open — a profile with no functional_assignment row IS assignable", () => {
    expect(isAssignable(NO_FA, ASSIGNMENTS)).toBe(true);
  });
});

describe("makeUserVisibility factory", () => {
  const vis = makeUserVisibility(ASSIGNMENTS);
  const everyone = [APP_MANAGER, IT, CAREGIVER, COORDINATOR, NO_FA];

  it("visibleUsers drops only system users (caregiver stays in a directory)", () => {
    expect(vis.visibleUsers(everyone).map((u) => u.id)).toEqual([
      CAREGIVER.id,
      COORDINATOR.id,
      NO_FA.id,
    ]);
  });

  it("assignableUsers drops system users AND caregivers", () => {
    expect(vis.assignableUsers(everyone).map((u) => u.id)).toEqual([
      COORDINATOR.id,
      NO_FA.id,
    ]);
  });

  it("roleFor resolves through the bound map", () => {
    expect(vis.roleFor(CAREGIVER)).toBe("caregiver");
    expect(vis.roleFor(NO_FA)).toBeNull();
  });
});
