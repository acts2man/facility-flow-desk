// Who may see and change the Maintenance group (executive directors and the office manager added).
// The database decides; these tests pin the screen helpers and check they agree with the migration text.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAINTENANCE_GROUP_EDIT_ROLES, MAINTENANCE_GROUP_ONLY_ROLES, canEditMaintenanceGroup, isMaintenanceGroupOnly,
  canSeeMaintenanceSettings, canSeeOverseerTabs, visibleCareHomeTabIds, OVERSEER_TODAY_TAB, OVERSEER_WALKTHROUGH_TAB,
} from "@/lib/overseerAccess";

const root = join(__dirname, "../../..");
const MIGRATION = readFileSync(join(root, "supabase/migrations/20261204043000_maintenance_group_exec_office_manager.sql"), "utf8");
const ROLLBACK = readFileSync(join(root, "supabase/rollbacks/20261204043000_rollback_maintenance_group_exec_office_manager.sql"), "utf8");
const CARE_HOME = readFileSync(join(root, "src/pages/CareHomeDetail.jsx"), "utf8");

const none = { is_overseer: false, is_leadership: false, is_maintenance_member: false };
const lead = { ...none, is_leadership: true };
const ALL_TABS = ["overview", "residents", OVERSEER_TODAY_TAB, OVERSEER_WALKTHROUGH_TAB, "maintenance"];

describe("canEditMaintenanceGroup", () => {
  it("allows a platform admin, app_manager, executive_director and office_manager", () => {
    expect(canEditMaintenanceGroup({ platformRole: "admin", functionalRole: null })).toBe(true);
    expect(canEditMaintenanceGroup({ platformRole: "user", functionalRole: "app_manager" })).toBe(true);
    expect(canEditMaintenanceGroup({ platformRole: "user", functionalRole: "executive_director" })).toBe(true);
    expect(canEditMaintenanceGroup({ platformRole: "user", functionalRole: "office_manager" })).toBe(true);
  });
  it("refuses every other role, the leadership roles that only SEE the list included", () => {
    for (const r of ["home_director", "compliance_manager", "home_overseer", "caregiver", "accounting_manager",
      "resident_services_coordinator", "home_admin", "placement_agent", "it_department", "care_home_director", null, undefined, ""]) {
      expect(canEditMaintenanceGroup({ platformRole: "user", functionalRole: r })).toBe(false);
    }
    expect(canEditMaintenanceGroup()).toBe(false);
    expect(canEditMaintenanceGroup({})).toBe(false);
  });
});

describe("who sees the section and the Today tab", () => {
  it("canSeeMaintenanceSettings with ONE argument is unchanged (leadership only)", () => {
    expect(canSeeMaintenanceSettings(lead)).toBe(true);
    expect(canSeeMaintenanceSettings(none)).toBe(false);
    expect(canSeeMaintenanceSettings(null)).toBe(false);
    expect(canSeeMaintenanceSettings({ ...none, is_maintenance_member: true })).toBe(false);
  });
  it("the office manager sees it (with her role); no other role gains it", () => {
    expect(canSeeMaintenanceSettings(none, "office_manager")).toBe(true);
    expect(canSeeMaintenanceSettings(null, "office_manager")).toBe(false); // access not loaded yet
    for (const r of ["home_overseer", "caregiver", "accounting_manager", "resident_services_coordinator", "home_admin", "placement_agent", null]) {
      expect(canSeeMaintenanceSettings(none, r)).toBe(false);
    }
    for (const r of ["home_director", "compliance_manager", "executive_director", "app_manager"]) {
      expect(canSeeMaintenanceSettings(lead, r)).toBe(true);
    }
  });
  it("only the office manager, and only without the overseer tabs, gets the group-only Today tab", () => {
    expect(isMaintenanceGroupOnly("office_manager", none)).toBe(true);
    expect(isMaintenanceGroupOnly("office_manager", { ...none, is_maintenance_member: true })).toBe(false);
    expect(isMaintenanceGroupOnly("office_manager", lead)).toBe(false);
    for (const r of ["executive_director", "app_manager", "home_director", "compliance_manager", "home_overseer", "caregiver", null]) {
      expect(isMaintenanceGroupOnly(r, none)).toBe(false);
    }
  });
  it("tabs: the office manager gains the Today tab only; everyone else's tabs are exactly as before", () => {
    const tabs = (role, access) => visibleCareHomeTabIds({ role, access, allTabIds: ALL_TABS });
    expect(tabs("office_manager", none)).toEqual(["overview", "residents", OVERSEER_TODAY_TAB, "maintenance"]);
    // roles that do not see the overseer tabs keep today's list
    for (const r of ["accounting_manager", "placement_agent", "caregiver", "home_admin", null]) {
      expect(tabs(r, none)).toEqual(["overview", "residents", "maintenance"]);
    }
    // roles that do see them keep both
    for (const r of ["executive_director", "app_manager", "home_director", "compliance_manager"]) {
      expect(tabs(r, lead)).toEqual(ALL_TABS);
    }
    expect(canSeeOverseerTabs(none)).toBe(false); // the shared rule itself was not widened
  });
});

describe("the migration agrees with the screen", () => {
  const fnBodies = (sql) => sql.split(/create or replace function /i).slice(1);
  it("replaces exactly the four existing functions and creates nothing else", () => {
    const names = fnBodies(MIGRATION).map((b) => b.match(/^public\.(\w+)\(/)[1]).sort();
    expect(names).toEqual(["maintenance_member_add", "maintenance_member_remove", "maintenance_member_set_primary", "maintenance_members_list"]);
    expect(MIGRATION).not.toMatch(/create (table|policy|trigger|view|index)/i);
    expect(MIGRATION).not.toMatch(/drop /i);
  });
  it("does not touch the shared role helpers", () => {
    expect(MIGRATION).not.toMatch(/create or replace function public\.(is_role_admin|overseer__role|overseer__is_leadership|overseer__is_member)\b/i);
  });
  it("each of the three changing functions allows exactly the roles the screen lists, plus is_role_admin()", () => {
    const dbRoles = [...MIGRATION.matchAll(/overseer__role\(\) in \(([^)]*)\)/g)].map((m) => m[1].replace(/['\s]/g, "").split(",").sort().join(","));
    expect(dbRoles).toHaveLength(3);
    for (const r of dbRoles) expect(r).toBe([...MAINTENANCE_GROUP_EDIT_ROLES].sort().join(","));
    expect([...MIGRATION.matchAll(/public\.is_role_admin\(\) or public\.overseer__role\(\) in/g)]).toHaveLength(3);
  });
  it("the list gate adds only the office manager", () => {
    expect(MIGRATION).toMatch(/overseer__is_leadership\(\) or public\.overseer__is_member\(\) or public\.overseer__role\(\) = 'office_manager'/);
    expect(MAINTENANCE_GROUP_ONLY_ROLES).toEqual(["office_manager"]);
  });
  it("keeps the rules inside the functions and the refusal text, and keeps anon and PUBLIC out", () => {
    for (const s of ["This person is the Primary.", "The Maintenance group needs at least one active member.", "Add this person to the Maintenance group first.",
      "That login is not active.", "Only an administrator can change this."]) {
      expect(MIGRATION).toContain(s);
      expect(ROLLBACK).toContain(s);
    }
    expect([...MIGRATION.matchAll(/revoke all on function public\.maintenance_\w+\([^)]*\) from public, anon;/g)]).toHaveLength(4);
    expect([...MIGRATION.matchAll(/\) to authenticated, service_role;/g)]).toHaveLength(4);
    expect(MIGRATION.trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });
  it("the rollback restores the old gate in all four functions", () => {
    const code = ROLLBACK.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(code).not.toMatch(/office_manager|executive_director/);
    expect([...ROLLBACK.matchAll(/if not public\.is_role_admin\(\) then/g)]).toHaveLength(3);
    expect(ROLLBACK).toContain("if not (public.overseer__is_leadership() or public.overseer__is_member()) then");
  });
});

describe("CareHomeDetail uses the helpers, not a role list of its own", () => {
  it("edit condition and section condition come from overseerAccess", () => {
    expect(CARE_HOME).toContain("canEditMaintenanceGroup({ platformRole: authUser?.role, functionalRole })");
    expect(CARE_HOME).toContain("canSeeMaintenanceSettings(overseerAccess, functionalRole)");
    expect(CARE_HOME).toContain("isMaintenanceGroupOnly(functionalRole, overseerAccess)");
    expect(CARE_HOME).not.toMatch(/functionalRole === "app_manager"/);
  });
});
