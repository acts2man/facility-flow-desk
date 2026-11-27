// issue-timesheet-links' server copies of "can open this page" must agree with the client's canAccess
// for every role and tab token - the drift alarm for the role check added to the signed-in path.
// /scheduling is the requested gate; /timesheets and /timecard-approval are the other pages whose
// buttons call the same function (see supabase/functions/_shared/timesheetLinkAccess.ts).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccess, ROLE_NAV_ACCESS } from "@/lib/permissions";
import { AVAILABLE_TABS, TAB_CHILDREN } from "@/lib/tabAccessConfig";
import {
  canOpenSchedulingPage, canOpenTimesheetsButtonPage, canOpenTimecardApprovalPage, canIssueTimesheetLinks,
  SCHEDULING_TAB_TOKENS, TIMESHEETS_PAGE_TAB_TOKENS, TIMECARD_APPROVAL_TAB_TOKENS,
} from "../../../supabase/functions/_shared/timesheetLinkAccess.ts";

const ROLES = [...Object.keys(ROLE_NAV_ACCESS), "made_up_role"];
const TOKENS = [
  ...new Set([
    ...AVAILABLE_TABS,
    "Communications", "Compliance", "Documents", "Facilities", "Finance", "Placement",
    "Reports", "Residents", "Setup", "System Settings", "System", "Workforce", "Bank Activity", "Billing",
    ...Object.entries(TAB_CHILDREN).flatMap(([g, kids]) => kids.map((k) => `${g}:${k.key}`)),
    "Workforce:pto",
  ]),
];
const active = (o = {}) => ({ email: "x@example.com", role: "user", is_admin: false, is_active: true, tab_access: [], ...o });

const PAGES = [
  ["/scheduling", canOpenSchedulingPage, SCHEDULING_TAB_TOKENS],
  ["/timesheets", canOpenTimesheetsButtonPage, TIMESHEETS_PAGE_TAB_TOKENS],
  ["/timecard-approval", canOpenTimecardApprovalPage, TIMECARD_APPROVAL_TAB_TOKENS],
];

describe.each(PAGES)("server copy of the %s rule matches canAccess", (P, serverFn, tokens) => {
  it("every role with no tab grant", () => {
    for (const r of ROLES) expect([r, serverFn(active(), [{ assigned_role: r }])]).toEqual([r, canAccess(r, "user", P, [], [])]);
  });
  it("every role x every single tab token", () => {
    for (const r of ROLES) for (const t of TOKENS) {
      expect([r, t, serverFn(active({ tab_access: [t] }), [{ assigned_role: r }])]).toEqual([r, t, canAccess(r, "user", P, [], [t])]);
    }
  });
  it("the token list is exactly what canAccess grants a caregiver-like seat", () => {
    // a seat with no route of its own, so only the tab grant can open it
    const granted = TOKENS.filter((t) => canAccess("caregiver", "user", P, [], [t])).sort();
    expect(granted).toEqual([...tokens].sort());
  });
  it("platform admin with no assignment row opens it", () => {
    expect(serverFn(active({ role: "admin" }), [])).toBe(canAccess(null, "admin", P, [], []));
  });
});

describe("the issue-timesheet-links rule", () => {
  it("send / re-send: Scheduling or Timesheets seats only, for every role and token", () => {
    for (const r of ROLES) for (const t of [null, ...TOKENS]) {
      const tabs = t ? [t] : [];
      const want = canAccess(r, "user", "/scheduling", [], tabs) || canAccess(r, "user", "/timesheets", [], tabs);
      expect([r, t, canIssueTimesheetLinks(active({ tab_access: tabs }), [{ assigned_role: r }], false)]).toEqual([r, t, want]);
    }
  });
  it("correction links add exactly the Timecard Approval seats", () => {
    for (const r of ROLES) for (const t of [null, ...TOKENS]) {
      const tabs = t ? [t] : [];
      const want = ["/scheduling", "/timesheets", "/timecard-approval"].some((P) => canAccess(r, "user", P, [], tabs));
      expect([r, t, canIssueTimesheetLinks(active({ tab_access: tabs }), [{ assigned_role: r }], true)]).toEqual([r, t, want]);
    }
  });
  it("no role outside the Workforce seats can use it: caregiver, placement, accounting, IT, RSC", () => {
    for (const r of ["caregiver", "care_home_staff", "home_admin", "accounting_manager", "resident_services_coordinator", "placement_agent", "it_department"]) {
      expect([r, canIssueTimesheetLinks(active(), [{ assigned_role: r }], true)]).toEqual([r, false]);
    }
  });
});

describe("the function is wired to the check", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "supabase/functions/issue-timesheet-links/index.ts"), "utf8");
  it("imports and calls canIssueTimesheetLinks on the signed-in path, before the shift-list rules", () => {
    expect(src).toContain('import { canIssueTimesheetLinks } from "../_shared/timesheetLinkAccess.ts"');
    const gate = src.indexOf("canIssueTimesheetLinks(profile");
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(src.indexOf("only_shift_ids_required"));
    expect(src).toContain('{ ok: false, error: "forbidden" }, 403');
  });
});
