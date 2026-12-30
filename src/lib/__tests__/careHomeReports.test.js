import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccess, canViewCareHomeReports, isCareHomeReportsPath, CARE_HOME_REPORTS_PATH, ROLE_NAV_ACCESS } from "@/lib/permissions";
import { buildNavGroups, ALL_NAV_ITEMS } from "@/lib/navConfig";
import { SEARCHABLE_PAGES } from "@/lib/searchablePages";
import {
  CARE_HOME_REPORT_TYPES, allowedCareHomeReports, resolveCareHomeReport, canOpenAnyCareHomeReport, careHomeReportRoles,
} from "@/lib/careHomeReports";
import { careHomeOptions, careHomeLabel, selectedHomeNumber, ALL_HOMES } from "@/lib/careHomeReportControls";

// Care Home Reports: one page, one route, one sidebar item; access is per REPORT. The page and the menu item are open
// to a seat exactly when it can open at least one report. Today there is one report (executives only).
const P = CARE_HOME_REPORTS_PATH;
const root = path.resolve(__dirname, "../../..");
const ROLES = [null, ...new Set([...Object.keys(ROLE_NAV_ACCESS), "executive_director", "app_manager", "office_manager", "home_overseer",
  "accounting_manager", "resident_services_coordinator", "placement_agent", "compliance_manager", "home_director", "caregiver", "it_department"])];
const EXEC = ["executive_director", "app_manager"];

const nav = (role, platform = "user", extra = [], tabs = []) => buildNavGroups(role, platform, extra, tabs).flatMap((g) => g.items);
const navItem = (role, ...r) => nav(role, ...r).find((i) => i.path === P);
const searchOffers = (role, platform = "user", extra = []) =>
  SEARCHABLE_PAGES.filter((p) => p.path === P).some((p) => canAccess(role, platform, p.path, extra));

describe("the route, the menu item and the search entry follow the report list", () => {
  it("the path is /care-home-reports and appears once in nav, once in search", () => {
    expect(P).toBe("/care-home-reports");
    expect(ALL_NAV_ITEMS.filter((i) => i.path === P)).toHaveLength(1);
    expect(ALL_NAV_ITEMS.find((i) => i.path === P)).toMatchObject({ group: "Reports", label: "Care Home Reports" });
    expect(SEARCHABLE_PAGES.filter((p) => p.path === P)).toHaveLength(1);
  });
  it("every role: route, menu item and search entry agree with 'can open at least one report'", () => {
    for (const role of ROLES) {
      const should = CARE_HOME_REPORT_TYPES.some((r) => r.roles.includes(role));
      expect(canViewCareHomeReports(role), String(role)).toBe(should);
      expect(canOpenAnyCareHomeReport(role), String(role)).toBe(should);
      expect(canAccess(role, "user", P, [], []), `route ${role}`).toBe(should);
      expect(!!navItem(role), `menu ${role}`).toBe(should);
      expect(searchOffers(role), `search ${role}`).toBe(should);
    }
    expect(EXEC.every((r) => canViewCareHomeReports(r))).toBe(true);
  });
  it("nothing widens it: platform admin, additional roles, tab grants, blanket seats", () => {
    expect(canAccess(null, "admin", P, [], [])).toBe(false);
    for (const role of ["office_manager", "compliance_manager", "accounting_manager", "home_director", "placement_agent", "caregiver", "it_department", "home_overseer"]) {
      expect(canAccess(role, "admin", P, EXEC, ["Reports", "Executive"]), role).toBe(false);
      expect(navItem(role, "admin", EXEC, ["Reports", "Executive"]), role).toBeUndefined();
    }
  });
  it("route matching ignores case and a trailing slash, like the other exec-only pages", () => {
    expect(isCareHomeReportsPath("/Care-Home-Reports/")).toBe(true);
    expect(canAccess("office_manager", "user", "/Care-Home-Reports/", [], [])).toBe(false);
  });
  it("Placement Reports keeps its own gate and does not offer the new report", () => {
    expect(canAccess("placement_agent", "user", "/agent-metrics", [], [])).toBe(true);
    expect(canAccess("placement_agent", "user", P, [], [])).toBe(false);
  });
  it("the route is declared once, under the same page the sidebar opens", () => {
    const routes = fs.readFileSync(path.join(root, "src/AuthenticatedRoutes.jsx"), "utf8");
    expect((routes.match(/path="\/care-home-reports"/g) || [])).toHaveLength(1);
    expect(routes).toMatch(/<Route path="\/care-home-reports" element=\{<CareHomeReports \/>\} \/>/);
    expect(routes).toMatch(/<Route path="\/agent-metrics" element=\{<PlacementReports \/>\} \/>/);
  });
});

describe("the list is the only place a report is declared", () => {
  const FAKE = { id: "fake_report", label: "Fake", group: "Fake Group", roles: ["home_director"], load: () => Promise.resolve({ default: () => null }) };
  afterEach(() => { const i = CARE_HOME_REPORT_TYPES.indexOf(FAKE); if (i >= 0) CARE_HOME_REPORT_TYPES.splice(i, 1); });

  it("every entry has an id, label, group, roles and a loader; ids are unique", () => {
    for (const r of CARE_HOME_REPORT_TYPES) {
      expect(typeof r.id).toBe("string");
      expect(r.label).toBeTruthy();
      expect(r.group).toBeTruthy();
      expect(r.roles.length).toBeGreaterThan(0);
      expect(typeof r.load).toBe("function");
    }
    expect(new Set(CARE_HOME_REPORT_TYPES.map((r) => r.id)).size).toBe(CARE_HOME_REPORT_TYPES.length);
  });
  it("one new entry is enough: the picker, the page gate and the menu item all pick it up", () => {
    expect(canViewCareHomeReports("home_director")).toBe(false);
    CARE_HOME_REPORT_TYPES.push(FAKE);
    expect(allowedCareHomeReports({ functionalRole: "home_director" }).map((r) => r.id)).toEqual(["fake_report"]);
    expect(allowedCareHomeReports({ functionalRole: "executive_director" }).map((r) => r.id)).toEqual(["overseer_accountability", "lic501_missing"]);
    expect(resolveCareHomeReport("fake_report", { functionalRole: "home_director" })).toBe("fake_report");
    expect(resolveCareHomeReport("fake_report", { functionalRole: "executive_director" })).toBe("overseer_accountability");   // per report, not per page
    expect(canViewCareHomeReports("home_director")).toBe(true);
    expect(canAccess("home_director", "user", P, [], [])).toBe(true);
    expect(careHomeReportRoles("fake_report")).toEqual(["home_director"]);
  });
  it("the page does not name any report", () => {
    const page = fs.readFileSync(path.join(root, "src/pages/CareHomeReports.jsx"), "utf8");
    expect(page).not.toMatch(/overseer/i);
    expect(page).toMatch(/Care Home Reports/);
  });
  it("careHomeReports.js imports nothing (permissions.js imports it; a back-import would be a cycle)", () => {
    const src = fs.readFileSync(path.join(root, "src/lib/careHomeReports.js"), "utf8");
    expect(src.match(/^import\s/gm)).toBeNull();
  });
});

describe("Home picker options", () => {
  const F = (o) => ({ id: o.id, name: o.name, home_number: o.n, status: "active", facility_type: "main", llc_id: "L", ...o });
  const facilities = [
    F({ id: "a", name: "#12 Twelve Oaks", n: "12" }), F({ id: "b", name: "#5 Test Home", n: "5" }), F({ id: "c", name: "Numberless", n: null }),
    F({ id: "d", name: "#7 Seven Pines", n: "7" }), F({ id: "e", name: "Closed", n: "9", status: "inactive" }), F({ id: "f", name: "Blank", n: "  " }),
  ];
  it("active, numbered homes by name, without home 5", () => {
    const o = careHomeOptions(facilities);
    expect(o.map((x) => x.id)).toEqual(["d", "a"]);   // "Seven Pines" before "Twelve Oaks" by cleaned name order of facilitiesInScope
    expect(o.map((x) => x.name)).toEqual(["Seven Pines", "Twelve Oaks"]);
    expect(careHomeLabel(o[1])).toBe("#12 Twelve Oaks");
  });
  it("home number for a pick; All Homes and an unknown id mean no narrowing", () => {
    const o = careHomeOptions(facilities);
    expect(selectedHomeNumber("a", o)).toBe("12");
    expect(selectedHomeNumber(ALL_HOMES, o)).toBeNull();
    expect(selectedHomeNumber("nope", o)).toBeNull();
  });
});
