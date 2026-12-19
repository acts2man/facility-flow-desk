import { describe, it, expect } from "vitest";
import {
  TAB_CHILDREN,
  childToken,
  getGrantedChildKeys,
  isGroupFullyGranted,
  setGroupGrant,
  findChildKeyForPath,
} from "@/lib/tabAccessConfig";
import { canAccess } from "@/lib/permissions";
import { buildNavGroups } from "@/lib/navConfig";

// A user with no functional role and no platform-admin: gating comes purely
// from tab_access. (canAccess falls back to "/" only when tab check misses.)
const asUser = (path, tabAccess) => canAccess("caregiver", "user", path, [], tabAccess);

const facilitiesChildPaths = TAB_CHILDREN.Facilities.flatMap(c => c.paths);
const workforceChildPaths = TAB_CHILDREN.Workforce.flatMap(c => c.paths);

describe("token model helpers", () => {
  it("bare group => all child keys", () => {
    expect(isGroupFullyGranted(["Facilities"], "Facilities")).toBe(true);
    expect(getGrantedChildKeys(["Facilities"], "Facilities"))
      .toEqual(TAB_CHILDREN.Facilities.map(c => c.key));
  });

  it("subset => only those child keys", () => {
    const grant = ["Facilities:bed-lease"];
    expect(isGroupFullyGranted(grant, "Facilities")).toBe(false);
    expect(getGrantedChildKeys(grant, "Facilities")).toEqual(["bed-lease"]);
  });

  it("setGroupGrant collapses a full selection to the bare group", () => {
    const allKeys = TAB_CHILDREN.Workforce.map(c => c.key);
    expect(setGroupGrant([], "Workforce", allKeys)).toEqual(["Workforce"]);
  });

  it("setGroupGrant stores child tokens for a subset", () => {
    expect(setGroupGrant([], "Workforce", ["staff-directory", "scheduling"]))
      .toEqual([childToken("Workforce", "staff-directory"), childToken("Workforce", "scheduling")]);
  });

  it("setGroupGrant with no keys removes the group entirely", () => {
    expect(setGroupGrant(["Workforce", "Billing"], "Workforce", [])).toEqual(["Billing"]);
  });

  it("setGroupGrant preserves other groups' tokens untouched", () => {
    const start = ["Billing", "Facilities:bed-lease", "Reports"];
    const next = setGroupGrant(start, "Facilities", ["care-homes"]);
    expect(next).toContain("Billing");
    expect(next).toContain("Reports");
    expect(next).toContain(childToken("Facilities", "care-homes"));
    expect(next).not.toContain(childToken("Facilities", "bed-lease"));
  });

  it("child registry partitions the group's full path set exactly", () => {
    // Union of children == what a bare-group grant unlocks (no gaps/overlap loss).
    const bare = asUser("/facilities", ["Facilities"]);
    expect(bare).toBe(true);
    for (const p of facilitiesChildPaths) {
      expect(asUser(p.replace(/:[^/]+/g, "1"), ["Facilities"])).toBe(true);
    }
  });
});

describe("route gate (canAccess)", () => {
  it("bare group unlocks every child path (unchanged behavior)", () => {
    for (const p of workforceChildPaths) {
      expect(asUser(p.replace(/:[^/]+/g, "1"), ["Workforce"])).toBe(true);
    }
  });

  it("child token unlocks only that child, hides siblings", () => {
    const grant = ["Workforce:scheduling"];
    expect(asUser("/scheduling", grant)).toBe(true);   // granted child
    expect(asUser("/staff", grant)).toBe(false);       // sibling hidden
    expect(asUser("/timelogs", grant)).toBe(false);    // sibling hidden
  });

  it("Facilities child grant is isolated to its paths", () => {
    const grant = ["Facilities:care-homes"];
    expect(asUser("/facilities", grant)).toBe(true);
    expect(asUser("/care-home", grant)).toBe(true);
    expect(asUser("/bed-lease", grant)).toBe(false);
    expect(asUser("/partner-facilities", grant)).toBe(false);
  });

  it("Payroll pages are role-locked: a bare Workforce grant does NOT open them", () => {
    // Payroll moved OUT of Workforce into its own pay-rate-tier section. A
    // Workforce tab grant must NEVER open payroll/contractor pages — pay data is
    // reachable ONLY via canViewPayRates, never via a tab grant.
    expect(asUser("/payroll-dashboard", ["Workforce"])).toBe(false);
    expect(asUser("/contractor-disbursement-export", ["Workforce"])).toBe(false);
    expect(asUser("/payout-preview", ["Workforce"])).toBe(false);
    expect(asUser("/contractors", ["Workforce"])).toBe(false);
  });

  it("payroll child tokens no longer exist — they expand to nothing", () => {
    // These grants used to open the pages; the children were removed, so the
    // deny-guard now blocks them for a non-tier user.
    expect(asUser("/payroll-dashboard", ["Workforce:payroll-dashboard"])).toBe(false);
    expect(asUser("/contractor-disbursement-export", ["Workforce:disbursement-export"])).toBe(false);
  });

  it("payroll stays blocked for a non-tier user with no covering grant", () => {
    expect(asUser("/payroll-dashboard", ["Workforce:scheduling"])).toBe(false);
    expect(asUser("/payroll-dashboard", ["Residents"])).toBe(false);
    expect(asUser("/contractor-disbursement-export", [])).toBe(false);
    expect(asUser("/payout-preview", [])).toBe(false);
    expect(asUser("/contractors", [])).toBe(false);
  });

  it("Payroll pages open for the pay-rate tier and stay closed for Team Lead / it_department", () => {
    for (const path of ["/payroll-dashboard", "/contractor-disbursement-export", "/payout-preview", "/contractors"]) {
      // Owner / Exec tier (canViewPayRates)
      expect(canAccess("app_manager", "user", path, [], [])).toBe(true);
      expect(canAccess("executive_director", "user", path, [], [])).toBe(true);
      expect(canAccess("office_manager", "user", path, [], [])).toBe(true);
      // Team Lead (compliance_manager) is blanket-nav but NOT in the pay tier.
      expect(canAccess("compliance_manager", "user", path, [], [])).toBe(false);
      // it_department: no payroll nav grant.
      expect(canAccess("it_department", "user", path, [], [])).toBe(false);
    }
  });

  it("payroll role-tier access is unchanged (office_manager) and it_department stays denied", () => {
    expect(canAccess("office_manager", "user", "/payroll-dashboard", [], [])).toBe(true);
    // it_department is in canAccessPayroll's list but has no downstream grant —
    // must remain denied (no regression from the deny-guard augmentation).
    expect(canAccess("it_department", "user", "/payroll-dashboard", [], [])).toBe(false);
  });

  it("unavailability grant opens the queue on both its current and legacy path", () => {
    expect(asUser("/unavailability", ["Workforce:unavailability"])).toBe(true);
    expect(asUser("/time-off", ["Workforce:unavailability"])).toBe(true);
    expect(asUser("/scheduling", ["Workforce:unavailability"])).toBe(false);
  });

  // Child keys are STORED in user_profile.tab_access, so renaming "pto" to
  // "unavailability" must not revoke the three users who hold the old token.
  it("the LEGACY Workforce:pto token still opens the renamed queue", () => {
    expect(asUser("/unavailability", ["Workforce:pto"])).toBe(true);
    expect(asUser("/time-off", ["Workforce:pto"])).toBe(true);
  });

  // The PTO Balances page was DELETED (it read entities that do not exist in
  // this database). Its stored token must expand to NOTHING — resolving it to
  // the unavailability queue would silently widen three users' access.
  it("the LEGACY Workforce:pto-balances token grants nothing at all", () => {
    expect(asUser("/pto-balances", ["Workforce:pto-balances"])).toBe(false);
    expect(asUser("/unavailability", ["Workforce:pto-balances"])).toBe(false);
    expect(asUser("/scheduling", ["Workforce:pto-balances"])).toBe(false);
  });

  it("other groups behave exactly as before (bare-only)", () => {
    expect(asUser("/billing-profiles", ["Billing"])).toBe(true);
    expect(asUser("/coded-transactions", ["Bank Activity"])).toBe(true);
    expect(asUser("/billing-profiles", ["Residents"])).toBe(false);
  });
});

describe("nav visibility (buildNavGroups)", () => {
  const labelsFor = (groups, groupLabel) =>
    (groups.find(g => g.label === groupLabel)?.items || []).map(i => i.label);

  it("bare Workforce grant shows the Workforce group but NOT payroll items", () => {
    const groups = buildNavGroups("caregiver", "user", [], ["Workforce"]);
    const labels = labelsFor(groups, "Workforce");
    expect(labels).toContain("Staff Directory");
    expect(labels).toContain("Scheduling");
    // Payroll moved to its own role-locked section — a Workforce grant no longer
    // lights it, and the Payroll group is not shown to a non-pay-tier user.
    expect(labels).not.toContain("Payroll Dashboard");
    expect(labels).not.toContain("Contractors");
    expect(groups.find(g => g.label === "Payroll")).toBeUndefined();
  });

  it("child grant shows only granted children, hides the rest", () => {
    const groups = buildNavGroups("caregiver", "user", [], ["Workforce:staff-directory", "Workforce:scheduling"]);
    const labels = labelsFor(groups, "Workforce");
    expect(labels).toEqual(expect.arrayContaining(["Staff Directory", "Scheduling"]));
    expect(labels).not.toContain("Time Clock");
    expect(labels).not.toContain("Unavailability");
    expect(labels).not.toContain("Payroll Dashboard"); // no owning child => hidden under granular
  });

  it("Facilities child grant lights only that child", () => {
    const groups = buildNavGroups("caregiver", "user", [], ["Facilities:bed-lease"]);
    const labels = labelsFor(groups, "Facilities");
    expect(labels).toContain("Room & Board");
    expect(labels).not.toContain("Care Homes");
    expect(labels).not.toContain("Partner Facilities");
  });

  it("findChildKeyForPath maps nav paths to their child", () => {
    expect(findChildKeyForPath("Facilities", "/facilities")).toBe("care-homes");
    expect(findChildKeyForPath("Workforce", "/timelogs")).toBe("time-clock");
    // Payroll Dashboard / Disbursement Export are no longer Workforce children —
    // they moved to the role-locked Payroll section, so no child owns them.
    expect(findChildKeyForPath("Workforce", "/payroll-dashboard")).toBeNull();
    expect(findChildKeyForPath("Workforce", "/contractor-disbursement-export")).toBeNull();
    // The deleted PTO Balances page no longer has a route or an owning child.
    expect(findChildKeyForPath("Workforce", "/pto-balances")).toBeNull();
    expect(findChildKeyForPath("Workforce", "/unavailability")).toBe("unavailability");
    // The pre-rename path still maps to the same child (the route is kept).
    expect(findChildKeyForPath("Workforce", "/time-off")).toBe("unavailability");
  });

  it("granular unavailability child surfaces its nav item; payroll never does", () => {
    const groups = buildNavGroups("caregiver", "user", [], ["Workforce:unavailability"]);
    const labels = labelsFor(groups, "Workforce");
    expect(labels).toContain("Unavailability");
    expect(labels).not.toContain("Staff Directory");
    // A Workforce child grant can never light a payroll item.
    expect(labels).not.toContain("Payroll Dashboard");
    expect(groups.find(g => g.label === "Payroll")).toBeUndefined();
  });

  it("the Payroll group shows for the pay-rate tier", () => {
    const groups = buildNavGroups("office_manager", "user", [], []);
    const labels = labelsFor(groups, "Payroll");
    expect(labels).toContain("Payout Preview");
    expect(labels).toContain("Payroll Dashboard");
    expect(labels).toContain("Disbursement Export");
    expect(labels).toContain("Contractors");
  });
});
