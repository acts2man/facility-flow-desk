import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccess, canViewLawsuits, isLawsuitsPath, LAWSUITS_PATH, ADMIN_PERSONNEL_PATH } from "@/lib/permissions";
import { buildNavGroups, GROUP_ORDER, ALL_NAV_ITEMS } from "@/lib/navConfig";
import { SEARCHABLE_PAGES } from "@/lib/searchablePages";
import { AVAILABLE_TABS } from "@/lib/tabAccessConfig";
import { REVIEW_SOURCES } from "@/lib/reviewDueSources";

// Lawsuits: PRIMARY functional role executive_director or app_manager — the
// client twin of public.is_legal_exec(). Nothing else widens it: no additional
// role, no tab_access token, no platform 'admin'.
const ALL_ROLES = [
  "app_manager", "executive_director", "office_manager", "compliance_manager",
  "it_department", "accounting_manager", "resident_services_coordinator",
  "placement_agent", "home_director", "home_admin", "caregiver", null,
];
const ALLOWED = new Set(["executive_director", "app_manager"]);
const EVERY_TOKEN = [...AVAILABLE_TABS, "Executive", "Administrative", "Lawsuits"];
const PATHS = [LAWSUITS_PATH, "/lawsuits/:id", "/lawsuits/3f1e2d4c-0000-4000-8000-000000000000", "/Lawsuits/", "/LAWSUITS/abc"];

const navPaths = (role, platform, extra = [], tabs = []) =>
  buildNavGroups(role, platform, extra, tabs).flatMap((g) => g.items.map((i) => i.path));

describe("canViewLawsuits", () => {
  it("admits only executive_director and app_manager", () => {
    for (const role of ALL_ROLES) expect(canViewLawsuits(role), String(role)).toBe(ALLOWED.has(role));
  });
  it("recognises every Lawsuits route form", () => {
    for (const p of PATHS) expect(isLawsuitsPath(p), p).toBe(true);
    expect(isLawsuitsPath("/lawsuits/a/b")).toBe(false);
    expect(isLawsuitsPath("/lawsuitsx")).toBe(false);
  });
});

describe("Lawsuits route gate", () => {
  it("allows exactly the two roles, for every platform role", () => {
    for (const role of ALL_ROLES) for (const platform of ["user", "admin"]) for (const p of PATHS) {
      expect(canAccess(role, platform, p, [], []), `${role}/${platform}/${p}`).toBe(ALLOWED.has(role));
    }
  });
  it("cannot be unlocked by any tab_access token or additional role", () => {
    for (const role of ALL_ROLES.filter((r) => !ALLOWED.has(r))) {
      expect(canAccess(role, "admin", LAWSUITS_PATH, ["executive_director", "app_manager", "operations"], EVERY_TOKEN), String(role)).toBe(false);
    }
  });
  it("is not narrowed for an allowed seat by a restrictive extra role or tokens", () => {
    for (const role of ALLOWED) {
      expect(canAccess(role, "user", LAWSUITS_PATH, ["accounting_manager"], ["Workforce"])).toBe(true);
    }
  });
});

describe("Executive sidebar group", () => {
  it("the group label is Executive; Administrative is gone", () => {
    expect(GROUP_ORDER).toContain("Executive");
    expect(GROUP_ORDER).not.toContain("Administrative");
    expect(ALL_NAV_ITEMS.some((i) => i.group === "Administrative")).toBe(false);
  });
  // Inventory guard: a new item must never appear in this group unnoticed,
  // because every item here is gated PER PAGE and the group grants nothing.
  // Recurring Tasks was added 2026-11-19 (canViewRecurringTasks — the same two
  // primary roles as Lawsuits; pinned in recurringTasksManagement.test.js).
  it("holds Administrative Personnel, Lawsuits, Permits & Projects and Recurring Tasks, nothing else", () => {
    const items = ALL_NAV_ITEMS.filter((i) => i.group === "Executive").map((i) => i.path).sort();
    expect(items).toEqual([ADMIN_PERSONNEL_PATH, LAWSUITS_PATH, "/permits-projects", "/recurring-tasks"].sort());
  });
  it("Executive is not a grantable tab, so no token can light the group", () => {
    expect(AVAILABLE_TABS).not.toContain("Executive");
  });
  it("shows Lawsuits only to the two roles, whatever tab_access or platform role", () => {
    for (const role of ALL_ROLES) for (const platform of ["user", "admin"]) {
      const shown = navPaths(role, platform, [], EVERY_TOKEN).filter((p) => p === LAWSUITS_PATH).length;
      const expected = ALLOWED.has(role) ? 1 : 0;
      expect(shown, `${role}/${platform}`).toBe(expected);
    }
  });
  it("a home_director seat sees no Executive group item at all", () => {
    const groups = buildNavGroups("home_director", "user", [], EVERY_TOKEN);
    expect(groups.find((g) => g.label === "Executive")).toBeUndefined();
  });
});

describe("global search and dashboard tile", () => {
  it("the search entry routes through the same gate", () => {
    const entry = SEARCHABLE_PAGES.find((p) => p.path === LAWSUITS_PATH);
    expect(entry).toBeTruthy();
    for (const role of ALL_ROLES) expect(canAccess(role, "admin", entry.path, [], EVERY_TOKEN), String(role)).toBe(ALLOWED.has(role));
  });
  it("the lawsuit tile source is visible only to the two roles", () => {
    const src = REVIEW_SOURCES.find((s) => s.key === "lawsuit");
    for (const role of ALL_ROLES) expect(src.canView({ functionalRole: role }), String(role)).toBe(ALLOWED.has(role));
  });
});

// Proof item 12 (structural half): Lawsuits screens never render a person's
// name or email directly — every author goes through makeLegalAuthorLabel
// ("CRM Admin" for a system-role account) — and the migration stores ids only.
describe("no author names stored or rendered directly", () => {
  const root = path.resolve(__dirname, "../../..");
  const files = [
    "src/pages/Lawsuits.jsx", "src/pages/LawsuitDetail.jsx", "src/components/dashboard/ReviewDueTile.jsx",
    ...fs.readdirSync(path.join(root, "src/components/lawsuits")).map((f) => `src/components/lawsuits/${f}`),
  ];
  it("Lawsuits UI files never read first_name / last_name / display_name / email", () => {
    for (const f of files) {
      const src = fs.readFileSync(path.join(root, f), "utf8");
      expect(/\b(first_name|last_name|display_name)\b|\.email\b/.test(src), f).toBe(false);
    }
  });
  it("the migration's legal tables carry user ids, never name/email columns", () => {
    const sql = fs.readFileSync(path.join(root, "supabase/migrations/20261009010601_lawsuits_legal_case.sql"), "utf8");
    const tableDefs = sql.match(/create table public\.legal_[a-z_]+ \([\s\S]*?\n\);/g) || [];
    expect(tableDefs.length).toBe(6);
    for (const def of tableDefs) expect(/\b(first_name|last_name|display_name|email)\b/.test(def), def.slice(0, 40)).toBe(false);
  });
});
