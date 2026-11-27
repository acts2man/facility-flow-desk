// render-timesheet-pdf (period PDFs, pay rates included) and send-period-recaps (preview / queue) decide
// access with canOpenTimesheetsPage. That function was refactored onto canOpenWorkforcePage so the
// issue-timesheet-links gate could reuse it. This test freezes the PRE-REFACTOR body (copied verbatim
// from main) and proves the refactor answers identically for every combination below, so redeploying
// render-timesheet-pdf or send-period-recaps cannot change who gets a PDF.

import { describe, it, expect } from "vitest";
import {
  canOpenTimesheetsPage, TIMESHEETS_BLANKET_ROLES, TIMESHEETS_TAB_TOKENS, type AssignmentRow, type ProfileRow,
} from "../timesheetPdfAccess.ts";

const TROY_EMAIL = "troy@reputationguardians.net";
const LEGACY_ROLE_ALIASES: Record<string, string> = {
  care_home_admin: "home_admin", care_home_director: "home_director", care_home_staff: "caregiver",
};
// ---- verbatim copy of main's canOpenTimesheetsPage (before the refactor) ----
function oldCanOpenTimesheetsPage(profile: ProfileRow | null, assignments: AssignmentRow[] | null): boolean {
  if (!profile || !Array.isArray(assignments)) return false;
  if (assignments.length > 1) return false;
  if (profile.is_active !== true && profile.email !== TROY_EMAIL) return false;
  const isPlatformAdmin = profile.role === "admin";
  const raw = assignments[0]?.assigned_role ?? null;
  let role = raw ? (LEGACY_ROLE_ALIASES[raw] ?? raw) : null;
  if (!role && isPlatformAdmin) role = "app_manager";
  if (!role) return false;
  if (TIMESHEETS_BLANKET_ROLES.includes(role)) return true;
  const tabs = Array.isArray(profile.tab_access) ? profile.tab_access : [];
  return tabs.some((t) => typeof t === "string" && TIMESHEETS_TAB_TOKENS.includes(t));
}

const ROLES = [
  null, undefined, "", "app_manager", "executive_director", "office_manager", "compliance_manager", "home_director", "care_home_director",
  "home_admin", "care_home_admin", "caregiver", "care_home_staff", "accounting_manager", "resident_services_coordinator",
  "placement_agent", "it_department", "operations", "made_up_role",
];
const TABS: unknown[] = [
  undefined, null, "Workforce", [], ["Workforce"], ["Workforce:timesheets"], ["Workforce:scheduling"], ["Workforce:timecard-approval"],
  ["Residents", "Placement"], ["Residents", "Workforce:timesheets"], [1, null, "Workforce"], [null], ["workforce"], ["Workforce "],
];
const EMAILS = [TROY_EMAIL, "x@example.com", null, undefined, ""];
const ACTIVE = [true, false, null, undefined];
const PROFILE_ROLES = ["admin", "user", null, undefined];
const IS_ADMIN = [true, false, null];

describe("canOpenTimesheetsPage is unchanged by the refactor", () => {
  it("answers exactly as main's version for every profile x assignment combination", () => {
    let n = 0;
    const assignmentSets: (AssignmentRow[] | null)[] = [null, [], ...ROLES.map((r) => [{ assigned_role: r as string }]),
      [{ assigned_role: "app_manager" }, { assigned_role: "caregiver" }], [{ assigned_role: "caregiver" }, { assigned_role: "caregiver" }], [{}]];
    for (const email of EMAILS) for (const is_active of ACTIVE) for (const role of PROFILE_ROLES) for (const is_admin of IS_ADMIN) for (const tab_access of TABS) {
      const profile = { email, is_active, role, is_admin, tab_access } as ProfileRow;
      for (const a of assignmentSets) {
        const want = oldCanOpenTimesheetsPage(profile, a);
        expect([n, canOpenTimesheetsPage(profile, a)]).toEqual([n, want]);
        n++;
      }
    }
    expect(n).toBeGreaterThan(50000);
    for (const a of assignmentSets) expect(canOpenTimesheetsPage(null, a)).toBe(false);
  });
  it("the exported role and token lists are unchanged", () => {
    expect(TIMESHEETS_BLANKET_ROLES).toEqual(["app_manager", "executive_director", "office_manager", "compliance_manager"]);
    expect(TIMESHEETS_TAB_TOKENS).toEqual(["Workforce", "Workforce:timesheets"]);
  });
});
