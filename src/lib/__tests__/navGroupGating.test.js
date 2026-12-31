import { describe, it, expect } from "vitest";
import { buildNavGroups } from "@/lib/navConfig";

// Regression: top-level sidebar groups are DEFAULT DENY and gated on tab_access
// for non-full-nav seats. compliance_manager ("Team Lead") is a blanket ROUTE
// role but its SIDEBAR must resolve purely from tab_access — it must NOT light
// Billing / Bank Activity / Reports / Setup / System / System Settings just
// because canAccess blanket-grants those routes.

const groupLabels = (groups) => groups.map(g => g.label);
const labelsFor = (groups, groupLabel) =>
  (groups.find(g => g.label === groupLabel)?.items || []).map(i => i.label);

// The exact 12 tokens the two affected Team Lead users carry in production.
const TEAM_LEAD_TOKENS = [
  "Residents", "Documents", "Communications", "Facilities:care-homes",
  "Workforce:scheduling", "Workforce:time-clock", "Workforce:timesheets", "Workforce:timecard-approval",
  // "Workforce:pto" / "Workforce:pto-balances" are the LEGACY keys these users
  // actually carry in production — kept verbatim here on purpose, so this test
  // proves the rename did not revoke them.
  "Workforce:pto", "Workforce:pto-balances", "Workforce:training", "Workforce:attendance-exceptions",
];

// "Reports" is no longer here: since 2026-12-30 Team Leads open Care Home Reports (the Walkthrough timing report), role-locked.
const UNGATED_FOR_TEAM_LEAD = ["Billing", "Bank Activity", "Setup", "System", "System Settings"];

describe("compliance_manager (Team Lead) sidebar is tab_access-gated (default deny)", () => {
  const groups = buildNavGroups("compliance_manager", "user", [], TEAM_LEAD_TOKENS);
  const labels = groupLabels(groups);

  it("shows ONLY the groups granted by the 12 tokens", () => {
    // null = the ungrouped top-level cluster (Dashboard / Team Hub / Support / Tasks).
    // Communications leads the named groups: it is the first collapsible group
    // in the sidebar as of 2026-11-24 (see communicationsNavOrder.test.js).
    // The SET granted by the tokens is unchanged — only its position moved.
    expect(labels).toEqual([null, "Communications", "Residents", "Facilities", "Workforce", "Reports", "Documents"]);
    // Reports holds only the role-locked Care Home Reports item (Walkthrough timing, 2026-12-30), never a finance report.
    expect(labelsFor(groups, "Reports")).toEqual(["Care Home Reports"]);
  });

  it("does NOT render any of the previously-ungated finance/admin groups", () => {
    for (const g of UNGATED_FOR_TEAM_LEAD) {
      expect(labels, `${g} must not render for Team Lead`).not.toContain(g);
    }
  });

  it("never renders Payroll (pay data is off-limits to this role)", () => {
    expect(labels).not.toContain("Payroll");
  });

  it("Facilities shows only the granted Care Homes child (plus the role-locked Overseer Calendar and Company Offices)", () => {
    // Overseer Calendar is role-locked like Administrator Certificates: Team Leads are Leadership for the overseers
    // (overseer__is_leadership), so they see it without a tab grant. Company Offices is the same /facilities page as
    // Care Homes (its Company Offices tab), so the Care Homes grant shows it too.
    expect(labelsFor(groups, "Facilities")).toEqual(["Care Homes", "Overseer Calendar", "Company Offices"]);
  });

  it("Workforce shows only the granted children, not Staff Directory", () => {
    const wf = labelsFor(groups, "Workforce");
    expect(wf).toContain("Scheduling");
    // The stored legacy "Workforce:pto" token still lights the renamed item.
    expect(wf).toContain("Unavailability");
    expect(wf).not.toContain("Staff Directory");
  });
});

describe("compliance_manager with NO tab_access sees only the universal top-level items", () => {
  it("renders the ungrouped cluster plus the role-locked items (Overseer Calendar, Administrator Certificates), no other operational group", () => {
    const groups = buildNavGroups("compliance_manager", "user", [], []);
    // Administrator Certificates is a role-locked item inside the Workforce group (canViewAdminCertificates), so a Team Lead
    // with no grant gets that single item and nothing else from Workforce; every other operational group stays hidden.
    expect(groupLabels(groups)).toEqual([null, "Facilities", "Workforce", "Reports"]);
    expect(labelsFor(groups, "Facilities")).toEqual(["Overseer Calendar"]);
    expect(labelsFor(groups, "Reports")).toEqual(["Care Home Reports"]);
    expect(labelsFor(groups, "Workforce")).toEqual(["Administrator Certificates"]);
  });
});

describe("full-nav seats lose nothing (blanket sidebar preserved)", () => {
  for (const role of ["app_manager", "executive_director", "office_manager"]) {
    it(`${role} still sees the finance/admin groups`, () => {
      const labels = groupLabels(buildNavGroups(role, "user", [], []));
      for (const g of ["Billing", "Bank Activity", "Reports", "Setup", "System", "System Settings", "Payroll"]) {
        expect(labels, `${role} should keep ${g}`).toContain(g);
      }
    });
  }
});

describe("allow-list roles are unchanged by the default-deny group gate", () => {
  it("accounting_manager keeps its Billing/Bank Activity/Setup groups", () => {
    const labels = groupLabels(buildNavGroups("accounting_manager", "user", [], []));
    expect(labels).toContain("Billing");
    expect(labels).toContain("Bank Activity");
    expect(labels).toContain("Setup");
    // But NOT blanket admin groups it never had.
    expect(labels).not.toContain("System");
  });

  it("placement_agent keeps Placement/Residents/Facilities, gains nothing", () => {
    const labels = groupLabels(buildNavGroups("placement_agent", "user", [], []));
    // Same SET as before; Communications moved to the front of the named groups
    // on 2026-11-24 (communicationsNavOrder.test.js pins the order itself).
    expect(labels).toEqual([null, "Communications", "Placement", "Residents", "Facilities", "Reports", "Documents"]);
  });
});
