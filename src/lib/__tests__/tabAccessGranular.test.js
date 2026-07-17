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

  it("bare Workforce grant now covers payroll + disbursement (tab grant opens role-locked pages)", () => {
    // Payroll Dashboard + Disbursement Export are now Workforce children, so a
    // bare Workforce grant expands to include them (intended).
    expect(asUser("/payroll-dashboard", ["Workforce"])).toBe(true);
    expect(asUser("/contractor-disbursement-export", ["Workforce"])).toBe(true);
  });

  it("granular payroll/disbursement child grant opens only that path for a non-payroll-tier user", () => {
    expect(asUser("/payroll-dashboard", ["Workforce:payroll-dashboard"])).toBe(true);
    expect(asUser("/contractor-disbursement-export", ["Workforce:payroll-dashboard"])).toBe(false);
    expect(asUser("/contractor-disbursement-export", ["Workforce:disbursement-export"])).toBe(true);
    expect(asUser("/payroll-dashboard", ["Workforce:disbursement-export"])).toBe(false);
  });

  it("payroll stays blocked for a non-tier user with no covering grant", () => {
    expect(asUser("/payroll-dashboard", ["Workforce:scheduling"])).toBe(false);
    expect(asUser("/payroll-dashboard", ["Residents"])).toBe(false);
    expect(asUser("/contractor-disbursement-export", [])).toBe(false);
  });

  it("payroll role-tier access is unchanged (office_manager) and it_department stays denied", () => {
    expect(canAccess("office_manager", "user", "/payroll-dashboard", [], [])).toBe(true);
    // it_department is in canAccessPayroll's list but has no downstream grant —
    // must remain denied (no regression from the deny-guard augmentation).
    expect(canAccess("it_department", "user", "/payroll-dashboard", [], [])).toBe(false);
  });

  it("PTO split: pto grant opens /time-off only; pto-balances grant opens /pto-balances only", () => {
    expect(asUser("/time-off", ["Workforce:pto"])).toBe(true);
    expect(asUser("/pto-balances", ["Workforce:pto"])).toBe(false);
    expect(asUser("/pto-balances", ["Workforce:pto-balances"])).toBe(true);
    expect(asUser("/time-off", ["Workforce:pto-balances"])).toBe(false);
  });

  it("other groups behave exactly as before (bare-only)", () => {
    expect(asUser("/billing-profiles", ["Billing"])).toBe(true);
    expect(asUser("/finance-gl", ["Bank Activity"])).toBe(true);
    expect(asUser("/billing-profiles", ["Residents"])).toBe(false);
  });
});

describe("nav visibility (buildNavGroups)", () => {
  const labelsFor = (groups, groupLabel) =>
    (groups.find(g => g.label === groupLabel)?.items || []).map(i => i.label);

  it("bare Workforce grant shows the full Workforce group", () => {
    const groups = buildNavGroups("caregiver", "user", [], ["Workforce"]);
    const labels = labelsFor(groups, "Workforce");
    expect(labels).toContain("Staff Directory");
    expect(labels).toContain("Scheduling");
    expect(labels).toContain("Payroll Dashboard"); // bare group still lights payroll nav (unchanged)
  });

  it("child grant shows only granted children, hides the rest", () => {
    const groups = buildNavGroups("caregiver", "user", [], ["Workforce:staff-directory", "Workforce:scheduling"]);
    const labels = labelsFor(groups, "Workforce");
    expect(labels).toEqual(expect.arrayContaining(["Staff Directory", "Scheduling"]));
    expect(labels).not.toContain("Time Clock");
    expect(labels).not.toContain("PTO");
    expect(labels).not.toContain("Payroll Dashboard"); // no owning child => hidden under granular
  });

  it("Facilities child grant lights only that child", () => {
    const groups = buildNavGroups("caregiver", "user", [], ["Facilities:bed-lease"]);
    const labels = labelsFor(groups, "Facilities");
    expect(labels).toContain("Bed Lease");
    expect(labels).not.toContain("Care Homes");
    expect(labels).not.toContain("Partner Facilities");
  });

  it("findChildKeyForPath maps nav paths to their child", () => {
    expect(findChildKeyForPath("Facilities", "/facilities")).toBe("care-homes");
    expect(findChildKeyForPath("Workforce", "/timelogs")).toBe("time-clock");
    // Payroll Dashboard / Disbursement Export / PTO Balances are now their own children.
    expect(findChildKeyForPath("Workforce", "/payroll-dashboard")).toBe("payroll-dashboard");
    expect(findChildKeyForPath("Workforce", "/contractor-disbursement-export")).toBe("disbursement-export");
    expect(findChildKeyForPath("Workforce", "/pto-balances")).toBe("pto-balances");
    expect(findChildKeyForPath("Workforce", "/time-off")).toBe("pto");
  });

  it("granular payroll/disbursement/pto-balances children surface their nav items", () => {
    const groups = buildNavGroups("caregiver", "user", [], ["Workforce:payroll-dashboard", "Workforce:pto-balances"]);
    const labels = labelsFor(groups, "Workforce");
    expect(labels).toContain("Payroll Dashboard");
    expect(labels).toContain("PTO Balances");
    expect(labels).not.toContain("Disbursement Export");
    expect(labels).not.toContain("PTO");
    expect(labels).not.toContain("Staff Directory");
  });
});
