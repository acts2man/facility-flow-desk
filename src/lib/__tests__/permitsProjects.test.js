import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canAccess, canViewPermitsProjects, isPermitsProjectsPath, PERMITS_PROJECTS_PATH,
  canViewLawsuits, LAWSUITS_PATH,
} from "@/lib/permissions";
import { buildNavGroups, ALL_NAV_ITEMS } from "@/lib/navConfig";
import { SEARCHABLE_PAGES } from "@/lib/searchablePages";
import { AVAILABLE_TABS } from "@/lib/tabAccessConfig";
import { REVIEW_SOURCES } from "@/lib/reviewDueSources";
import {
  STAGES, stageLabel, nextReviewDate, filterItems, effectiveLlcId, shouldOfferResolve,
  makePermitAuthorLabel, SYSTEM_AUTHOR_LABEL, PERMITS_DUE_URL,
} from "@/lib/permitItems";
import {
  isPermitTask, withPermitTaskVisibility, inSharedPermitQueue, permitItemHref,
} from "@/lib/sharedExecTasks";
import { isLegalTask, inSharedLegalQueue } from "@/lib/legalTasks";

// Permits & Projects: today PRIMARY functional role executive_director or
// app_manager — the client twin of public.is_exec_projects_access(), a SEPARATE
// predicate from the lawsuits one.
const ALL_ROLES = [
  "app_manager", "executive_director", "office_manager", "compliance_manager",
  "it_department", "accounting_manager", "resident_services_coordinator",
  "placement_agent", "home_director", "home_admin", "caregiver", null,
];
const ALLOWED = new Set(["executive_director", "app_manager"]);
const EVERY_TOKEN = [...AVAILABLE_TABS, "Executive", "Permits & Projects", "Lawsuits"];
const PATHS = [PERMITS_PROJECTS_PATH, "/permits-projects/:id", "/permits-projects/3f1e2d4c-0000-4000-8000-000000000000", "/Permits-Projects/", "/PERMITS-PROJECTS/abc"];
const navPaths = (role, platform, extra = [], tabs = []) =>
  buildNavGroups(role, platform, extra, tabs).flatMap((g) => g.items.map((i) => i.path));
const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATION = "supabase/migrations/20261009040006_permits_projects.sql";

describe("canViewPermitsProjects", () => {
  it("admits only executive_director and app_manager (today)", () => {
    for (const role of ALL_ROLES) expect(canViewPermitsProjects(role), String(role)).toBe(ALLOWED.has(role));
  });
  it("is a separate function from canViewLawsuits", () => {
    expect(canViewPermitsProjects).not.toBe(canViewLawsuits);
  });
  it("recognises every route form", () => {
    for (const p of PATHS) expect(isPermitsProjectsPath(p), p).toBe(true);
    expect(isPermitsProjectsPath("/permits-projects/a/b")).toBe(false);
    expect(isPermitsProjectsPath("/permits-projectsx")).toBe(false);
  });
});

describe("route gate", () => {
  it("allows exactly the two roles, for every platform role", () => {
    for (const role of ALL_ROLES) for (const platform of ["user", "admin"]) for (const p of PATHS) {
      expect(canAccess(role, platform, p, [], []), `${role}/${platform}/${p}`).toBe(ALLOWED.has(role));
    }
  });
  it("cannot be unlocked by any tab_access token or additional role", () => {
    for (const role of ALL_ROLES.filter((r) => !ALLOWED.has(r))) {
      expect(canAccess(role, "admin", PERMITS_PROJECTS_PATH, ["executive_director", "app_manager", "operations"], EVERY_TOKEN), String(role)).toBe(false);
    }
  });
  it("Lawsuits routing is unchanged", () => {
    for (const role of ALL_ROLES) expect(canAccess(role, "admin", LAWSUITS_PATH, [], [])).toBe(ALLOWED.has(role));
  });
});

describe("sidebar, search and dashboard tile", () => {
  it("sits in the Executive group right after Lawsuits", () => {
    const exec = ALL_NAV_ITEMS.filter((i) => i.group === "Executive").map((i) => i.path);
    expect(exec.indexOf(PERMITS_PROJECTS_PATH)).toBe(exec.indexOf(LAWSUITS_PATH) + 1);
    expect(ALL_NAV_ITEMS.find((i) => i.path === PERMITS_PROJECTS_PATH).label).toBe("Permits & Projects");
  });
  it("is shown only to the two roles, whatever tab_access or platform role", () => {
    for (const role of ALL_ROLES) for (const platform of ["user", "admin"]) {
      const shown = navPaths(role, platform, [], EVERY_TOKEN).filter((p) => p === PERMITS_PROJECTS_PATH).length;
      expect(shown, `${role}/${platform}`).toBe(ALLOWED.has(role) ? 1 : 0);
    }
  });
  it("the search entry routes through the same gate", () => {
    const entry = SEARCHABLE_PAGES.find((p) => p.path === PERMITS_PROJECTS_PATH);
    expect(entry).toBeTruthy();
    for (const role of ALL_ROLES) expect(canAccess(role, "admin", entry.path, [], EVERY_TOKEN), String(role)).toBe(ALLOWED.has(role));
  });
  it("adds a second tile card after the lawsuit one, behind its own rule", () => {
    // Lawsuits first, permits second (later sources append after them).
    expect(REVIEW_SOURCES.map((s) => s.key).slice(0, 2)).toEqual(["lawsuit", "permit"]);
    const src = REVIEW_SOURCES.find((s) => s.key === "permit");
    expect(src.title).toBe("Permits & Projects");
    expect(src.viewAllHref).toBe(PERMITS_DUE_URL);
    expect(src.itemHref({ item_id: "x1" })).toBe("/permits-projects/x1");
    expect(src.subtitle({ stage: "corrections_requested" })).toBe("Corrections requested");
    for (const role of ALL_ROLES) expect(src.canView({ functionalRole: role }), String(role)).toBe(ALLOWED.has(role));
  });
});

describe("pure helpers", () => {
  it("six stages in order", () => {
    expect(STAGES.map((s) => s.value)).toEqual(["plan_drafted", "submitted", "corrections_requested", "approved", "inspection", "final"]);
    expect(stageLabel("plan_drafted")).toBe("Plan drafted");
  });
  it("weekly Monday cadence lands on the coming Monday", () => {
    expect(nextReviewDate("2026-10-08", 7, 1)).toBe("2026-10-12"); // Thu → Mon (what the live dry run returned)
    expect(nextReviewDate("2026-10-12", 7, 1)).toBe("2026-10-19"); // Mon → next Mon
    expect(nextReviewDate("2026-10-08", 10, null)).toBe("2026-10-18");
  });
  it("Final offers Resolve; nothing else does", () => {
    for (const s of STAGES) expect(shouldOfferResolve(s.value)).toBe(s.value === "final");
  });
  it("LLC follows the home when one is chosen", () => {
    const facilities = [{ id: "f1", llc_id: "LLC-0005" }];
    expect(effectiveLlcId({ facilityId: "f1", llcId: "LLC-9999" }, facilities)).toBe("LLC-0005");
    expect(effectiveLlcId({ facilityId: "", llcId: "LLC-0002" }, facilities)).toBe("LLC-0002");
    expect(effectiveLlcId({ facilityId: "", llcId: "" }, facilities)).toBe(null);
  });
  it("the list never shows a removed item; resolved only on request; due filter", () => {
    const rows = [
      { id: "a", stage: "submitted", kind: "permit", next_review_date: "2026-10-05" },
      { id: "b", stage: "final", kind: "project", resolved_on: "2026-10-01" },
      { id: "c", stage: "submitted", kind: "permit", next_review_date: "2026-10-05", deleted_at: "2026-10-06T00:00:00Z" },
      { id: "d", stage: "approved", kind: "project", next_review_date: "2026-10-20" },
    ];
    const ids = (o) => filterItems(rows, { today: "2026-10-08", ...o }).map((r) => r.id);
    expect(ids({})).toEqual(["a", "d"]);
    expect(ids({ includeResolved: true })).toEqual(["a", "b", "d"]);
    expect(ids({ dueOnly: true })).toEqual(["a"]);
    expect(ids({ kind: "project", includeResolved: true })).toEqual(["b", "d"]);
  });
  it("a system-role author renders as CRM Admin; others keep their name", () => {
    const users = { u1: { id: "u1", email: "builder@example.com", first_name: "Builder" }, u2: { id: "u2", email: "ed@example.com", first_name: "Exec", last_name: "One" } };
    const roles = [{ user_email: "BUILDER@example.com", assigned_role: "app_manager" }];
    const label = makePermitAuthorLabel(users, roles);
    expect(SYSTEM_AUTHOR_LABEL).toBe("CRM Admin");
    expect(label("u1")).toBe("CRM Admin");
    expect(label("u2")).toBe("Exec One");
    expect(label(null)).toBe("—");
  });
});

describe("permit tasks in the Tasks module", () => {
  const permit = { id: "t1", task_type: "permit_item", status: "pending", source_entity_id: "i1" };
  const legal = { id: "t2", task_type: "legal_case", status: "pending", source_entity_id: "c1" };
  const other = { id: "t3", task_type: "general", status: "pending", assigned_to: "u9" };
  it("hidden from a seat that may not see Permits & Projects; lawsuit tasks untouched by this filter", () => {
    expect(withPermitTaskVisibility([permit, legal, other], false)).toEqual([legal, other]);
    expect(withPermitTaskVisibility([permit, legal, other], true)).toEqual([permit, legal, other]);
  });
  it("an open permit task is in the shared queue; a closed or cancelled one is not", () => {
    expect(inSharedPermitQueue(permit)).toBe(true);
    expect(inSharedPermitQueue(permit, false)).toBe(false);
    expect(inSharedPermitQueue({ ...permit, status: "cancelled" })).toBe(false);
    expect(inSharedPermitQueue({ ...permit, status: "approved" })).toBe(false);
    expect(inSharedPermitQueue(legal)).toBe(false);
  });
  it("the two helpers never claim each other's tasks", () => {
    expect(isPermitTask(legal)).toBe(false);
    expect(isLegalTask(permit)).toBe(false);
    expect(inSharedLegalQueue(permit, true)).toBe(false);
  });
  it("links to the item, optionally opening Log update", () => {
    expect(permitItemHref(permit)).toBe("/permits-projects/i1");
    expect(permitItemHref(permit, { log: true })).toBe("/permits-projects/i1?log=1");
  });
});

describe("no author names stored or rendered directly", () => {
  const files = [
    "src/pages/PermitsProjects.jsx", "src/pages/PermitDetail.jsx",
    ...fs.readdirSync(path.join(root, "src/components/permits")).map((f) => `src/components/permits/${f}`),
  ];
  it("Permits UI files never read first_name / last_name / display_name / email", () => {
    for (const f of files) expect(/\b(first_name|last_name|display_name)\b|\.email\b/.test(read(f)), f).toBe(false);
  });
  it("the permit tables carry user ids, never name/email columns", () => {
    const defs = read(MIGRATION).match(/create table public\.permit_[a-z_]+ \([\s\S]*?\n\);/g) || [];
    expect(defs.length).toBe(5);
    for (const def of defs) expect(/\b(first_name|last_name|display_name|email)\b/.test(def), def.slice(0, 40)).toBe(false);
  });
});

describe("migration", () => {
  const sql = read(MIGRATION);
  const code = sql.replace(/^\s*--.*$/gm, "");
  it("every permit table policy and the bucket use is_exec_projects_access(), never is_legal_exec()", () => {
    const policies = code.match(/create policy[\s\S]*?;/g) || [];
    const permitPolicies = policies.filter((p) => /permit/.test(p));
    expect(permitPolicies.length).toBe(12);
    // The two system_alert guards refuse an alert about a permit task for
    // EVERY role, so they key on is_permit_task() alone.
    const alertGuards = permitPolicies.filter((p) => /on public\.system_alert/.test(p));
    expect(alertGuards.length).toBe(2);
    for (const p of alertGuards) expect(p).toMatch(/not public\.is_permit_task\(/);
    for (const p of permitPolicies.filter((x) => !alertGuards.includes(x))) {
      expect(p, p.slice(0, 60)).toMatch(/is_exec_projects_access\(\)/);
      expect(p, p.slice(0, 60)).not.toMatch(/is_legal_exec/);
    }
  });
  it("touches no lawsuit table, function, policy or bucket", () => {
    expect(code).not.toMatch(/(create|alter|drop)\s+(table|view|trigger|policy)\s+(if exists\s+)?("?[\w.]*)?legal/i);
    expect(code).not.toMatch(/\bon\s+public\.legal_/i);
    expect(code).not.toMatch(/create or replace function public\.(is_legal_exec|is_legal_task|legal_)/);
    expect(code).not.toMatch(/legal-documents/);
    expect(code).not.toMatch(/drop policy/i);
  });
  it("review_due_items keeps #896's lawsuit block word for word", () => {
    const block = (s) => /-- Source: lawsuits[\s\S]*?end if;/.exec(s)?.[0];
    const old = read("supabase/migrations/20261009010601_lawsuits_legal_case.sql");
    expect(block(sql)).toBeTruthy();
    expect(block(sql)).toBe(block(old));
  });
  it("the task policies keep the lawsuit branch and add the permit branch", () => {
    for (const name of ["task_select", "task_update", "task_delete"]) {
      const stmt = new RegExp(`alter policy ${name} on public\\.task[\\s\\S]*?;`).exec(code)[0];
      expect(stmt).toMatch(/when task_type = 'legal_case' then public\.is_legal_exec\(\)/);
      expect(stmt).toMatch(/when task_type = 'permit_item' then public\.is_exec_projects_access\(\)/);
    }
  });
  it("one shared task, no parties; private bucket; no storage update/delete; no seed rows", () => {
    expect(sql).toMatch(/add constraint task_permit_item_no_parties_check/);
    expect(sql).toMatch(/values \('permit-documents', 'permit-documents', false,/);
    expect(code).not.toMatch(/on storage\.objects\s+for (update|delete|all)/);
    // Outside function bodies ($$ … $$) nothing is inserted into a permit table.
    const topLevel = code.replace(/\$\$[\s\S]*?\$\$/g, "");
    expect(topLevel).not.toMatch(/insert into public\.permit_/);
  });
});
