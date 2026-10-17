// /timesheets and the pay-period PDF. Owner decision 2026-10-17: anyone who can
// open /timesheets may download the period sheet, rates included. So:
//   1. the page offers the period buttons to everyone on it (no extra gate), and
//   2. render-timesheet-pdf's server copy of "can open /timesheets"
//      (canOpenTimesheetsPage) agrees with the client's canAccess for every
//      role, additional role and tab token — this is the drift alarm.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccess, ROLE_NAV_ACCESS } from "@/lib/permissions";
import { AVAILABLE_TABS, TAB_CHILDREN } from "@/lib/tabAccessConfig";
import {
  canOpenTimesheetsPage,
  TIMESHEETS_BLANKET_ROLES,
  TIMESHEETS_TAB_TOKENS,
} from "../../../supabase/functions/_shared/timesheetPdfAccess.ts";

const src = fs.readFileSync(path.join(process.cwd(), "src/pages/Timesheets.jsx"), "utf8");
const P = "/timesheets";

// Every functional role the client knows, plus a role it doesn't.
const ROLES = [...Object.keys(ROLE_NAV_ACCESS), "made_up_role"];
// Every stored token shape: bare groups (grantable + legacy route groups) and
// every Group:child token, including the legacy Workforce:pto key.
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

describe("server copy of the /timesheets rule matches canAccess", () => {
  it("every role, with no tab grant", () => {
    for (const r of ROLES) {
      expect([r, canOpenTimesheetsPage(active(), [{ assigned_role: r }])]).toEqual([r, canAccess(r, "user", P, [], [])]);
    }
  });

  it("every role × every single tab token", () => {
    for (const r of ROLES) for (const t of TOKENS) {
      const server = canOpenTimesheetsPage(active({ tab_access: [t] }), [{ assigned_role: r }]);
      expect([r, t, server]).toEqual([r, t, canAccess(r, "user", P, [], [t])]);
    }
  });

  it("additional roles never open it (server ignores them; so does canAccess)", () => {
    for (const r of ROLES) for (const a of ROLES) {
      expect([r, a, canAccess(r, "user", P, [a], [])]).toEqual([r, a, canAccess(r, "user", P, [], [])]);
    }
  });

  it("the server's role and token lists are exactly what canAccess grants", () => {
    expect(ROLES.filter((r) => canAccess(r, "user", P, [], []))).toEqual(
      expect.arrayContaining(TIMESHEETS_BLANKET_ROLES),
    );
    expect(ROLES.filter((r) => canAccess(r, "user", P, [], [])).sort()).toEqual([...TIMESHEETS_BLANKET_ROLES].sort());
    expect(TOKENS.filter((t) => canAccess("home_director", "user", P, [], [t])).sort()).toEqual([...TIMESHEETS_TAB_TOKENS].sort());
  });

  it("platform admin (role 'admin') with no assignment row defaults to app_manager (AuthContext)", () => {
    expect(canOpenTimesheetsPage(active({ role: "admin" }), [])).toBe(true);
    // is_admin never reaches the client (base44.auth.me() drops it), so it
    // gets Pending Access there; the server must refuse it too.
    expect(canOpenTimesheetsPage(active({ is_admin: true }), [])).toBe(false);
    expect(canAccess("app_manager", "admin", P)).toBe(true);
  });

  it("legacy role names are normalized like AuthContext", () => {
    expect(canOpenTimesheetsPage(active({ tab_access: ["Workforce"] }), [{ assigned_role: "care_home_director" }])).toBe(true);
    expect(canOpenTimesheetsPage(active(), [{ assigned_role: "care_home_director" }])).toBe(false);
  });

  it("page gates: inactive → no (Troy excepted); non-admin without a role → no", () => {
    expect(canOpenTimesheetsPage(active({ is_active: false }), [{ assigned_role: "executive_director" }])).toBe(false);
    expect(canOpenTimesheetsPage(active({ is_active: false, email: "troy@reputationguardians.net" }), [{ assigned_role: "app_manager" }])).toBe(true);
    expect(canOpenTimesheetsPage(active({ tab_access: ["Workforce"] }), [])).toBe(false);
  });

  it("fails closed on odd input", () => {
    expect(canOpenTimesheetsPage(null, [])).toBe(false);
    expect(canOpenTimesheetsPage(active(), null)).toBe(false);
    expect(canOpenTimesheetsPage(active(), [{ assigned_role: "app_manager" }, { assigned_role: "caregiver" }])).toBe(false);
    expect(canOpenTimesheetsPage(active({ tab_access: "Workforce" }), [{ assigned_role: "home_director" }])).toBe(false);
  });
});

describe("Timesheets.jsx offers the period PDF to everyone on the page", () => {
  it("no pay-rate gate on the period buttons or the bulk modal", () => {
    expect(src).not.toMatch(/canPeriodPdf/);
    expect(src).toMatch(/<Button size="sm" variant="outline" onClick=\{\(\) => setShowBulk\(true\)\}/);
    expect(src).toContain("{showBulk && <BulkDownloadModal");
    expect(src).toContain("onDownloadPeriod={downloadPeriod} dlPeriod={dlPeriod}");
    expect(src).toContain("{r.staffId && r.llcId && (() => {");
  });

  it("daily PDFs are untouched", () => {
    const daily = src.match(/onDownloadDaily=\{[^}]*\}/g) || [];
    expect(daily.length).toBeGreaterThanOrEqual(3);
    for (const p of daily) expect(p).toBe("onDownloadDaily={downloadDaily}");
  });
});
