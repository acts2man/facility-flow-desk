import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canAccess, canViewLicensing, canRemoveLicensing, isLicensingPath, LICENSING_PATH,
  canViewLawsuits, canViewPermitsProjects, LAWSUITS_PATH, PERMITS_PROJECTS_PATH,
} from "@/lib/permissions";
import { buildNavGroups, ALL_NAV_ITEMS } from "@/lib/navConfig";
import { SEARCHABLE_PAGES } from "@/lib/searchablePages";
import { AVAILABLE_TABS } from "@/lib/tabAccessConfig";
import { REVIEW_SOURCES } from "@/lib/reviewDueSources";
import {
  KINDS, STAGES_BY_KIND, allStageOptions, stagesFor, firstStage, stageLabel, kindLabel, shouldOfferResolve, nextReviewDate,
  dueReason, filterItems, licensingResponsibleCandidates, effectiveLlcId, makeLicensingAuthorLabel, isDeadlinePassed, LICENSING_DUE_URL,
} from "@/lib/licensingItems";
import {
  isLicensingTask, withLicensingTaskVisibility, inSharedLicensingQueue, licensingItemHref,
} from "@/lib/licensingTasks";
import { isPermitTask, withPermitTaskVisibility, inSharedPermitQueue } from "@/lib/sharedExecTasks";
import { isLegalTask, withLegalTaskVisibility, inSharedLegalQueue } from "@/lib/legalTasks";

const ALL_ROLES = [
  "app_manager", "executive_director", "home_director", "office_manager", "compliance_manager",
  "it_department", "accounting_manager", "resident_services_coordinator",
  "placement_agent", "home_admin", "caregiver", null,
];
const ALLOWED = new Set(["executive_director", "app_manager", "home_director", "compliance_manager"]);
const ADMINS = new Set(["executive_director", "app_manager"]);
const EVERY_TOKEN = [...AVAILABLE_TABS, "Executive", "Licensing", "Lawsuits", "Permits & Projects"];
const PATHS = [LICENSING_PATH, "/licensing/:id", "/licensing/3f1e2d4c-0000-4000-8000-000000000000", "/Licensing/", "/LICENSING/abc"];
const navPaths = (role, platform, extra = [], tabs = []) =>
  buildNavGroups(role, platform, extra, tabs).flatMap((g) => g.items.map((i) => i.path));
const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATION = "supabase/migrations/20261009042645_licensing.sql";
const MIGRATION2 = "supabase/migrations/20261207210500_licensing_team_leads_kinds_responsible.sql";
const PERMITS_MIGRATION = "supabase/migrations/20261009040006_permits_projects.sql";

describe("access", () => {
  it("Licensing: executive_director, app_manager, home_director, compliance_manager (Team Lead) — by role", () => {
    for (const role of ALL_ROLES) expect(canViewLicensing(role), String(role)).toBe(ALLOWED.has(role));
  });
  it("Remove: executive_director and app_manager only", () => {
    for (const role of ALL_ROLES) expect(canRemoveLicensing(role), String(role)).toBe(ADMINS.has(role));
  });
  it("a home_director still gets neither Lawsuits nor Permits & Projects", () => {
    expect(canViewLawsuits("home_director")).toBe(false);
    expect(canViewPermitsProjects("home_director")).toBe(false);
    for (const p of [LAWSUITS_PATH, PERMITS_PROJECTS_PATH]) {
      expect(canAccess("home_director", "user", p, [], EVERY_TOKEN), p).toBe(false);
    }
  });
  it("route gate: exactly the four roles, every platform role, every route form", () => {
    for (const p of PATHS) expect(isLicensingPath(p), p).toBe(true);
    expect(isLicensingPath("/licensing/a/b")).toBe(false);
    for (const role of ALL_ROLES) for (const platform of ["user", "admin"]) for (const p of PATHS) {
      expect(canAccess(role, platform, p, [], []), `${role}/${platform}/${p}`).toBe(ALLOWED.has(role));
    }
  });
  it("cannot be unlocked by any tab_access token or additional role", () => {
    for (const role of ALL_ROLES.filter((r) => !ALLOWED.has(r))) {
      expect(canAccess(role, "admin", LICENSING_PATH, ["executive_director", "home_director", "operations"], EVERY_TOKEN), String(role)).toBe(false);
    }
  });
});

describe("sidebar, search and dashboard tile", () => {
  it("is a TOP-LEVEL item (not in the Executive group)", () => {
    const item = ALL_NAV_ITEMS.find((i) => i.path === LICENSING_PATH);
    expect(item.group).toBe(null);
    expect(item.label).toBe("Licensing");
  });
  it("is shown only to the four roles, whatever tab_access or platform role", () => {
    for (const role of ALL_ROLES) for (const platform of ["user", "admin"]) {
      const shown = navPaths(role, platform, [], EVERY_TOKEN).filter((p) => p === LICENSING_PATH).length;
      expect(shown, `${role}/${platform}`).toBe(ALLOWED.has(role) ? 1 : 0);
    }
  });
  it("a home_director's sidebar has Licensing and no Lawsuits / Permits / Executive group", () => {
    const groups = buildNavGroups("home_director", "user", [], EVERY_TOKEN);
    const paths = groups.flatMap((g) => g.items.map((i) => i.path));
    expect(paths).toContain(LICENSING_PATH);
    expect(paths).not.toContain(LAWSUITS_PATH);
    expect(paths).not.toContain(PERMITS_PROJECTS_PATH);
    expect(groups.find((g) => g.label === "Executive")).toBeUndefined();
  });
  it("the search entry routes through the same gate", () => {
    const entry = SEARCHABLE_PAGES.find((p) => p.path === LICENSING_PATH);
    expect(entry).toBeTruthy();
    for (const role of ALL_ROLES) expect(canAccess(role, "admin", entry.path, [], EVERY_TOKEN), String(role)).toBe(ALLOWED.has(role));
  });
  it("third tile card; a home_director sees ONLY the licensing card", () => {
    expect(REVIEW_SOURCES.map((s) => s.key)).toEqual(["lawsuit", "permit", "licensing"]);
    const lic = REVIEW_SOURCES.find((s) => s.key === "licensing");
    expect(lic.title).toBe("Licensing");
    expect(lic.viewAllHref).toBe(LICENSING_DUE_URL);
    expect(lic.itemHref({ item_id: "x" })).toBe("/licensing/x");
    const shownTo = (role) => REVIEW_SOURCES.filter((s) => s.canView({ functionalRole: role })).map((s) => s.key);
    expect(shownTo("home_director")).toEqual(["licensing"]);
    expect(shownTo("compliance_manager")).toEqual(["licensing"]);
    expect(shownTo("executive_director")).toEqual(["lawsuit", "permit", "licensing"]);
    expect(shownTo("app_manager")).toEqual(["lawsuit", "permit", "licensing"]);
    for (const role of ALL_ROLES.filter((r) => !ALLOWED.has(r))) expect(shownTo(role), String(role)).toEqual([]);
  });
  it("the Home Director dashboard renders the tile; MobileHome does not", () => {
    expect(read("src/components/dashboard/HomeDirectorDashboard.jsx")).toMatch(/<ReviewDueTile \/>/);
    const mobile = ["src/pages/MobileHome.jsx", "src/pages/mobile/MobileHome.jsx"].find((f) => fs.existsSync(path.join(root, f)));
    if (mobile) expect(read(mobile)).not.toMatch(/ReviewDueTile/);
  });
});

describe("kinds and stages", () => {
  it("five kinds, one stage list each; a stage value shared by two kinds has one label", () => {
    expect(KINDS.map((k) => k.value)).toEqual(["application", "license_change", "enforcement", "appeal", "annual_visit"]);
    expect(KINDS.find((k) => k.value === "appeal").label).toBe("Appeals");
    expect(KINDS.find((k) => k.value === "annual_visit").label).toBe("Annual Visits");
    expect(stagesFor("appeal").map((s) => [s.value, s.label])).toEqual([
      ["preparing", "Preparing"], ["filed", "Filed"], ["hearing_scheduled", "Hearing scheduled"],
      ["decision_pending", "Decision pending"], ["decided", "Decided"],
    ]);
    expect(stagesFor("annual_visit").map((s) => [s.value, s.label])).toEqual([
      ["scheduled", "Scheduled"], ["visit_completed", "Visit completed"], ["report_received", "Report received"],
      ["corrections_due", "Corrections due"], ["closed", "Closed"],
    ]);
    expect(firstStage("appeal")).toBe("preparing");
    expect(firstStage("annual_visit")).toBe("scheduled");
    expect(kindLabel("appeal")).toBe("Appeals");
    expect(shouldOfferResolve("appeal", "decided")).toBe(true);
    expect(shouldOfferResolve("annual_visit", "closed")).toBe(true);
    const labelOf = {};
    for (const kind of Object.keys(STAGES_BY_KIND)) for (const st of STAGES_BY_KIND[kind]) {
      expect(labelOf[st.value] ?? st.label, st.value).toBe(st.label);
      labelOf[st.value] = st.label;
    }
    expect(allStageOptions().map((o) => o.value)).toEqual([...new Set(Object.values(STAGES_BY_KIND).flat().map((o) => o.value))]);
    expect(stagesFor("application").map((s) => s.value)).toEqual(["preparing", "submitted", "under_review", "corrections_requested", "inspection", "approved"]);
    expect(stagesFor("license_change")).toEqual(stagesFor("application"));
    expect(stagesFor("enforcement").map((s) => s.value)).toEqual(["notice_received", "response_due", "response_submitted", "monitoring", "probation", "closed"]);
    expect(firstStage("enforcement")).toBe("notice_received");
    expect(stageLabel("response_due")).toBe("Response due");
    expect(kindLabel("license_change")).toBe("License change");
  });
  it("the client lists match public.licensing_stages() in the migration exactly", () => {
    const sql = read(MIGRATION2);
    const fn = /function public\.licensing_stages\(p_kind text\)[\s\S]*?\$\$([\s\S]*?)\$\$/.exec(sql)[1];
    for (const kind of Object.keys(STAGES_BY_KIND)) {
      const m = new RegExp(`when '${kind}'\\s+then array\\[([^\\]]*)\\]`).exec(fn);
      expect(m, kind).not.toBeNull();
      const sqlList = m[1].split(",").map((x) => x.trim().replace(/'/g, ""));
      expect(sqlList, kind).toEqual(STAGES_BY_KIND[kind].map((s) => s.value));
    }
  });
  it("only the LAST stage of a kind offers Resolve", () => {
    for (const kind of Object.keys(STAGES_BY_KIND)) {
      const list = stagesFor(kind);
      list.forEach((s, i) => expect(shouldOfferResolve(kind, s.value), `${kind}/${s.value}`).toBe(i === list.length - 1));
    }
    expect(shouldOfferResolve("enforcement", "approved")).toBe(false);
  });
});

describe("due rule (review OR deadline)", () => {
  const today = "2026-10-08";
  it("reports the reason", () => {
    expect(dueReason({ next_review_date: "2026-10-05" }, today)).toBe("review");
    expect(dueReason({ next_review_date: "2026-10-12", next_deadline_date: "2026-10-08" }, today)).toBe("deadline");
    expect(dueReason({ next_review_date: "2026-10-01", next_deadline_date: "2026-10-02" }, today)).toBe("both");
    expect(dueReason({ next_review_date: "2026-10-12", next_deadline_date: "2026-10-20" }, today)).toBe(null);
    expect(dueReason({ next_review_date: "2026-10-01", resolved_on: "2026-10-02" }, today)).toBe(null);
    expect(dueReason({ next_review_date: "2026-10-01", deleted_at: "x" }, today)).toBe(null);
  });
  it("deadline shows red from the day it falls due", () => {
    expect(isDeadlinePassed("2026-10-08", today)).toBe(true);
    expect(isDeadlinePassed("2026-10-09", today)).toBe(false);
  });
  it("list filter: removed never; resolved on request; due = review or deadline", () => {
    const rows = [
      { id: "a", kind: "enforcement", stage: "response_due", next_review_date: "2026-10-12", next_deadline_date: "2026-10-07" },
      { id: "b", kind: "application", stage: "submitted", next_review_date: "2026-10-12" },
      { id: "c", kind: "application", stage: "approved", resolved_on: "2026-10-01" },
      { id: "d", kind: "enforcement", stage: "monitoring", next_review_date: "2026-10-01", deleted_at: "x" },
    ];
    const ids = (o) => filterItems(rows, { today, ...o }).map((r) => r.id);
    expect(ids({})).toEqual(["a", "b"]);
    expect(ids({ dueOnly: true })).toEqual(["a"]);
    expect(ids({ includeResolved: true, kind: "application" })).toEqual(["b", "c"]);
  });
  it("weekly Monday cadence", () => {
    expect(nextReviewDate("2026-10-08", 7, 1)).toBe("2026-10-12");
  });
  it("LLC follows the home", () => {
    expect(effectiveLlcId({ facilityId: "f1", llcId: "X" }, [{ id: "f1", llc_id: "LLC-0005" }])).toBe("LLC-0005");
  });
  it("a system-role author renders as CRM Admin", () => {
    const label = makeLicensingAuthorLabel(
      { u1: { id: "u1", email: "b@x.test" }, u2: { id: "u2", email: "h@x.test", first_name: "Home", last_name: "Director" } },
      [{ user_email: "B@x.test", assigned_role: "app_manager" }],
    );
    expect(label("u1")).toBe("CRM Admin");
    expect(label("u2")).toBe("Home Director");
  });
});

// ── Tasks page: the SHIPPED expressions in src/pages/Tasks.jsx, evaluated ────
// Lawsuit and permit tasks must open their own dialogs and sit in the same
// queues exactly as before; licensing tasks get theirs. These pull the exact
// source text of the visibility pipeline, the My Queue predicate and the three
// dialogs' task/open props, and run them.
const TASKS_SRC = read("src/pages/Tasks.jsx");
const grab = (re, what) => {
  const m = re.exec(TASKS_SRC);
  if (!m) throw new Error(`Tasks.jsx: could not find ${what}`);
  return m[1];
};
const QUEUE_EXPR = grab(/const myQueueAll = useMemo\(\s*\(\) =>\s*tasks\.filter\(\s*\(t\) =>([\s\S]*?),\s*\),\s*\[tasks,/, "My Queue predicate")
  .replace(/\/\/.*$/gm, "");
const queuePredicate = new Function(
  "user", "coveredIds", "canSeeLawsuits", "inSharedLicensingQueue", "inSharedPermitQueue", "inSharedLegalQueue",
  `return (t) => (${QUEUE_EXPR});`,
);
const dialogProps = (name) => {
  const block = grab(new RegExp(`<${name}\\b([\\s\\S]*?)\\/>`), name);
  const task = /\btask=\{([\s\S]*?)\}\n/.exec(block)[1];
  const open = /\bopen=\{([\s\S]*?)\}\n/.exec(block)[1];
  return {
    task: new Function("tasks", "detailTaskId", "isLicensingTask", "isPermitTask", `return (${task});`),
    open: new Function("tasks", "detailTaskId", "isLicensingTask", "isPermitTask", `return (${open});`),
  };
};
const DIALOGS = ["LicensingTaskDialog", "PermitTaskDialog", "TaskDetailDialog"].map((n) => [n, dialogProps(n)]);

/** The page's visibility pipeline + My Queue + dialog routing, for one seat. */
function simulate(role, rows, userId = "me") {
  expect(TASKS_SRC).toMatch(/const loadedTasks = useMemo\(\(\) => withLicensingTaskVisibility\(fetchedTasks, canSeeLicensing\)/);
  expect(TASKS_SRC).toMatch(/const allTasks = useMemo\(\(\) => withPermitTaskVisibility\(loadedTasks, canSeePermits\)/);
  expect(TASKS_SRC).toMatch(/const base = withLegalTaskVisibility\(allTasks, canSeeLawsuits\);/);
  const loaded = withLicensingTaskVisibility(rows, canViewLicensing(role));
  const all = withPermitTaskVisibility(loaded, canViewPermitsProjects(role));
  const tasks = withLegalTaskVisibility(all, canViewLawsuits(role));
  const pred = queuePredicate({ id: userId }, new Set(), canViewLawsuits(role), inSharedLicensingQueue, inSharedPermitQueue, inSharedLegalQueue);
  const queue = tasks.filter(pred).map((t) => t.id);
  const opens = (id) => DIALOGS.filter(([, d]) => d.open(tasks, id, isLicensingTask, isPermitTask) && d.task(tasks, id, isLicensingTask, isPermitTask))
    .map(([n]) => n);
  return { visible: tasks.map((t) => t.id), queue, opens };
}

describe("Tasks page routing (shipped expressions)", () => {
  const rows = [
    { id: "legal", task_type: "legal_case", status: "pending" },
    { id: "permit", task_type: "permit_item", status: "pending" },
    { id: "lic", task_type: "licensing_item", status: "pending" },
    { id: "lic-closed", task_type: "licensing_item", status: "cancelled" },
    { id: "mine", task_type: "general", status: "pending", assigned_to: "me" },
  ];
  it("executive seats: every shared task in the queue; each type opens ITS dialog, exactly one", () => {
    for (const role of ["executive_director", "app_manager"]) {
      const s = simulate(role, rows);
      expect(s.queue, role).toEqual(["legal", "permit", "lic", "mine"]);
      expect(s.opens("legal")).toEqual(["TaskDetailDialog"]);
      expect(s.opens("permit")).toEqual(["PermitTaskDialog"]);
      expect(s.opens("lic")).toEqual(["LicensingTaskDialog"]);
      expect(s.opens("mine")).toEqual(["TaskDetailDialog"]);
    }
  });
  it("home_director: licensing only — never a lawsuit or permit task", () => {
    const s = simulate("home_director", rows);
    expect(s.visible).toEqual(["lic", "lic-closed", "mine"]);
    expect(s.queue).toEqual(["lic", "mine"]);
    expect(s.opens("legal")).toEqual([]);
    expect(s.opens("permit")).toEqual([]);
    expect(s.opens("lic")).toEqual(["LicensingTaskDialog"]);
  });
  it("a licensing task with an assignee leaves the shared queue and sits in the assignee's own", () => {
    const assigned = [
      { id: "lic-shared", task_type: "licensing_item", status: "pending" },
      { id: "lic-mine", task_type: "licensing_item", status: "pending", assigned_to: "me" },
      { id: "lic-theirs", task_type: "licensing_item", status: "pending", assigned_to: "someone-else" },
    ];
    for (const role of ["executive_director", "home_director", "compliance_manager"]) {
      const s = simulate(role, assigned);
      expect(s.visible, role).toEqual(["lic-shared", "lic-mine", "lic-theirs"]);
      expect(s.queue, role).toEqual(["lic-shared", "lic-mine"]);
      expect(s.opens("lic-mine")).toEqual(["LicensingTaskDialog"]);
    }
    expect(inSharedLicensingQueue({ task_type: "licensing_item", status: "pending", assigned_to: "x" })).toBe(false);
    expect(inSharedLicensingQueue({ task_type: "licensing_item", status: "pending" })).toBe(true);
  });
  it("compliance_manager (Team Lead) sees licensing tasks only, never a lawsuit or permit task", () => {
    const s = simulate("compliance_manager", rows);
    expect(s.visible).toEqual(["lic", "lic-closed", "mine"]);
    expect(s.queue).toEqual(["lic", "mine"]);
    expect(s.opens("legal")).toEqual([]);
    expect(s.opens("permit")).toEqual([]);
  });
  it("other seats: no shared task at all", () => {
    for (const role of ["office_manager", "accounting_manager", "caregiver"]) {
      const s = simulate(role, rows);
      expect(s.visible, role).toEqual(["mine"]);
      expect(s.queue, role).toEqual(["mine"]);
    }
  });
  it("licensing helpers never claim lawsuit or permit tasks (and vice versa)", () => {
    expect(isLicensingTask(rows[0]) || isLicensingTask(rows[1])).toBe(false);
    expect(isPermitTask(rows[2]) || isLegalTask(rows[2])).toBe(false);
    expect(licensingItemHref({ source_entity_id: "i1" }, { log: true })).toBe("/licensing/i1?log=1");
  });
});

describe("lawsuit isolation and no names", () => {
  const uiFiles = [
    "src/pages/Licensing.jsx", "src/pages/LicensingDetail.jsx", "src/lib/licensingItems.js",
    "src/lib/licensingItemsData.js", "src/lib/licensingTasks.js",
    ...fs.readdirSync(path.join(root, "src/components/licensing")).map((f) => `src/components/licensing/${f}`),
  ];
  it("no licensing file touches lawsuit or permit code, tables or buckets", () => {
    for (const f of uiFiles) {
      // Code only: comments may NAME the other sections' helpers to say they are untouched.
      const src = read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
      expect(/legal|lawsuit|permit_|permitItems|sharedExecTasks|legal-documents|permit-documents/i.test(src), f).toBe(false);
    }
  });
  it("licensing UI never reads first_name / last_name / display_name / email directly", () => {
    for (const f of uiFiles.filter((x) => !x.endsWith("licensingItems.js") && !x.endsWith("licensingItemsData.js"))) {
      expect(/\b(first_name|last_name|display_name)\b|\.email\b/.test(read(f)), f).toBe(false);
    }
  });
});

describe("migration", () => {
  const sql = read(MIGRATION);
  const code = sql.replace(/^\s*--.*$/gm, "");
  const rdi = (s) => /create or replace function public\.review_due_items\(\)[\s\S]*?\n\$\$;/.exec(s)[0];
  const block = (s, label) => new RegExp(`-- Source: ${label}[\\s\\S]*?end if;`).exec(rdi(s))?.[0];
  it("every licensing policy keys on is_licensing_access(); the alert guards on is_licensing_task()", () => {
    const policies = (code.match(/create policy[\s\S]*?;/g) || []).filter((p) => /licensing/.test(p));
    expect(policies.length).toBe(12);
    for (const p of policies) {
      if (/on public\.system_alert/.test(p)) expect(p).toMatch(/not public\.is_licensing_task\(/);
      else expect(p, p.slice(0, 60)).toMatch(/is_licensing_access\(\)/);
      expect(p).not.toMatch(/is_legal_exec|is_exec_projects_access|legal_|permit_/);
    }
  });
  it("Remove is gated by is_licensing_admin() inside the RPC", () => {
    const fn = /function public\.licensing_item_remove[\s\S]*?\$\$([\s\S]*?)\$\$/.exec(sql)[1];
    expect(fn).toMatch(/if not public\.is_licensing_admin\(\) then/);
    expect(/function public\.is_licensing_admin\(\)[\s\S]*?in \('executive_director', 'app_manager'\)/.test(sql)).toBe(true);
    expect(/function public\.is_licensing_access\(\)[\s\S]*?in \('executive_director', 'app_manager', 'home_director'\)/.test(sql)).toBe(true);
  });
  it("review_due_items keeps the lawsuit and permit blocks word for word", () => {
    const prev = read(PERMITS_MIGRATION);
    for (const label of ["lawsuits", "permits & projects"]) {
      expect(block(sql, label), label).toBeTruthy();
      expect(block(sql, label), label).toBe(block(prev, label));
    }
    expect(block(sql, "licensing")).toMatch(/if public\.is_licensing_access\(\) then/);
  });
  it("outside review_due_items and the task CASE, nothing references lawsuit or permit objects", () => {
    const rest = code
      .replace(/comment on (function|table|view) [\s\S]*?';\n/g, "") // catalog descriptions only
      .replace(/create or replace function public\.review_due_items\(\)[\s\S]*?\n\$\$;/, "")
      .replace(/alter policy task_\w+ on public\.task[\s\S]*?;/g, "");
    expect(rest).not.toMatch(/legal|permit/i);
  });
  it("the task policies keep the lawsuit and permit branches and add the licensing one", () => {
    for (const name of ["task_select", "task_update", "task_delete"]) {
      const stmt = new RegExp(`alter policy ${name} on public\\.task[\\s\\S]*?;`).exec(code)[0];
      expect(stmt).toMatch(/when task_type = 'legal_case' then public\.is_legal_exec\(\)/);
      expect(stmt).toMatch(/when task_type = 'permit_item' then public\.is_exec_projects_access\(\)/);
      expect(stmt).toMatch(/when task_type = 'licensing_item' then public\.is_licensing_access\(\)/);
    }
  });
  it("five tables with ids only; private bucket; no storage update/delete; no seed rows; kind locked", () => {
    const defs = sql.match(/create table public\.licensing_[a-z_]+ \([\s\S]*?\n\);/g) || [];
    expect(defs.length).toBe(5);
    for (const def of defs) expect(/\b(first_name|last_name|display_name|email)\b/.test(def)).toBe(false);
    expect(sql).toMatch(/values \('licensing-documents', 'licensing-documents', false,/);
    expect(code).not.toMatch(/on storage\.objects\s+for (update|delete|all)/);
    expect(code.replace(/\$\$[\s\S]*?\$\$/g, "")).not.toMatch(/insert into public\.licensing_/);
    expect(sql).toMatch(/The kind of a licensing item cannot change/);
  });
});


describe("migration 20261207210500: Team Leads, Appeals / Annual Visits, responsible person", () => {
  const sql = read(MIGRATION2);
  const code = sql.replace(/^\s*--.*$/gm, "");
  const fnBody = (name) => new RegExp(`function public\\.${name}\\([^)]*\\)[\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`).exec(code)?.[1] || "";

  it("is_licensing_access adds compliance_manager; is_licensing_admin and the care-home gate are not touched", () => {
    expect(/function public\.is_licensing_access\(\)[\s\S]*?in \('executive_director', 'app_manager', 'home_director', 'compliance_manager'\)/.test(code)).toBe(true);
    expect(code).not.toMatch(/function public\.is_licensing_admin/);
    expect(code).not.toMatch(/is_facility_licensing_access/);
    expect(code).not.toMatch(/\bcreate or replace function public\.licensing_item_remove[\s\S]*?is_licensing_access\(\)/);
    expect(fnBody("licensing_item_remove")).toMatch(/if not public\.is_licensing_admin\(\) then/);
  });
  it("the kind CHECK, stage list and stage labels carry the two new kinds", () => {
    expect(code).toMatch(/check \(kind in \('application', 'license_change', 'enforcement', 'appeal', 'annual_visit'\)\)/);
    const labels = fnBody("licensing_stage_label");
    for (const kind of Object.keys(STAGES_BY_KIND)) for (const st of STAGES_BY_KIND[kind]) {
      expect(labels, st.value).toContain(`when '${st.value}'`);
      expect(new RegExp(`when '${st.value}'\\s+then '${st.label}'`).test(labels), `${st.value} label`).toBe(true);
    }
  });
  it("the task CHECK relaxes ONLY assigned_to / assigned_by; reviewer, approver and escalation stay NULL", () => {
    const chk = /add constraint task_licensing_item_no_parties_check check \(([\s\S]*?)\n\);/.exec(code)[1];
    expect(chk).toMatch(/reviewer_id is null and requested_approver_id is null and escalated_to is null/);
    expect(chk).not.toMatch(/assigned_to|assigned_by/);
    // the guard trigger (no delete, no re-type / re-link) is not replaced here
    expect(code).not.toMatch(/function public\.task_licensing_item_guard/);
    expect(code).not.toMatch(/alter policy task_/);
  });
  it("every task a licensing RPC makes is made inside it, with the flag on", () => {
    for (const name of ["licensing_item_create", "licensing_item_update"]) {
      expect(fnBody(name), name).toMatch(/set_config\('app\.licensing_item_rpc', 'on', true\)/);
    }
    // sync is only ever called from those RPCs; browsers cannot insert a licensing task (guard) or write the new columns directly
    expect(code).toMatch(/new\.responsible_user_id is distinct from old\.responsible_user_id/);
    expect(code).toMatch(/new\.next_deadline_date is distinct from old\.next_deadline_date/);
    expect(read("src/lib/licensingItemsData.js")).not.toMatch(/from\("task"\)|from\("licensing_item"\)\.(insert|update)/);
  });
  it("the responsible person is validated in the database and never an app_manager / it_department login", () => {
    const f = fnBody("licensing_assignable_user");
    expect(f).toMatch(/assigned_role in \('executive_director', 'home_director', 'compliance_manager'\)/);
    expect(f).toMatch(/assigned_role in \('app_manager', 'it_department'\)/);
    expect(f).toMatch(/exclude_from_task_assignment/);
    expect(fnBody("licensing_item_create")).toMatch(/licensing_assignable_user\(v_user\)/);
    expect(fnBody("licensing_item_update")).toMatch(/licensing_assignable_user\(v_new\.responsible_user_id\)/);
  });
  it("dates come from Pacific time, and assigned_by uses the attribution mapping", () => {
    expect(fnBody("licensing_item_create")).toMatch(/at time zone 'America\/Los_Angeles'/);
    expect(code).not.toMatch(/current_date|now\(\)::date|CURRENT_TIMESTAMP::date/i);
    expect(fnBody("licensing_sync_item_tasks")).toMatch(/effective_actor_uuid\(auth\.uid\(\)\)/);
  });
  it("every definer / new function revokes public and anon; the migration ends by reloading the schema", () => {
    for (const fn of ["is_licensing_access()", "licensing_assignable_user(uuid)", "licensing_sync_item_tasks(uuid)",
      "licensing_item_update(uuid, jsonb)", "licensing_item_create(jsonb)"]) {
      expect(code, fn).toContain(`revoke all on function public.${fn} from public, anon;`);
    }
    expect(code.trim().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });
  it("no destructive statement beyond swapping the two CHECK constraints", () => {
    expect(code).not.toMatch(/\b(drop table|drop column|truncate|delete from|alter column [a-z_]+ type)\b/i);
    const drops = code.match(/\bdrop constraint [a-z_]+/gi) || [];
    expect(drops.sort()).toEqual(["drop constraint licensing_item_kind_check", "drop constraint task_licensing_item_no_parties_check"]);
  });
});

describe("responsible person picker", () => {
  const assignments = [
    { user_email: "ed@x.test", assigned_role: "executive_director" },
    { user_email: "hd@x.test", assigned_role: "home_director" },
    { user_email: "tl@x.test", assigned_role: "compliance_manager" },
    { user_email: "app@x.test", assigned_role: "app_manager" },
    { user_email: "it@x.test", assigned_role: "it_department" },
    { user_email: "cg@x.test", assigned_role: "caregiver" },
    { user_email: "pa@x.test", assigned_role: "placement_agent" },
  ];
  const users = [
    { id: "ed", email: "ED@x.test", first_name: "Ellen", last_name: "Director", is_active: true },
    { id: "hd", email: "hd@x.test", first_name: "Hal", last_name: "Home", is_active: true },
    { id: "tl", email: "tl@x.test", display_name: "Tina Lead", is_active: true },
    { id: "app", email: "app@x.test", first_name: "Troy", last_name: "Johnson", is_active: true },
    { id: "it", email: "it@x.test", first_name: "Ida", last_name: "Tech", is_active: true },
    { id: "cg", email: "cg@x.test", first_name: "Cara", last_name: "Giver", is_active: true },
    { id: "pa", email: "pa@x.test", first_name: "Pat", last_name: "Agent", is_active: true },
    { id: "gone", email: "tl2@x.test", first_name: "Gone", last_name: "Person", is_active: false },
    { id: "optout", email: "ed@x.test", first_name: "Opt", last_name: "Out", is_active: true, exclude_from_task_assignment: true },
    { id: "norole", email: "nobody@x.test", first_name: "No", last_name: "Role", is_active: true },
  ];
  it("offers executive_director, home_director and compliance_manager only; never app_manager or it_department", () => {
    const got = licensingResponsibleCandidates(users, assignments);
    expect(got.map((p) => p.id).sort()).toEqual(["ed", "hd", "tl"]);
    expect(got.map((p) => p.name).join(" ")).not.toMatch(/Troy|Johnson/);
    expect(got.find((p) => p.id === "tl").name).toBe("Tina Lead");
  });
  it("is sorted by name and tolerates empty inputs", () => {
    const names = licensingResponsibleCandidates(users, assignments).map((p) => p.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(licensingResponsibleCandidates(null, null)).toEqual([]);
  });
  it("both forms use the field; the Overview Save goes through the RPC", () => {
    expect(read("src/components/licensing/ItemDialogs.jsx")).toMatch(/<ResponsiblePersonField/);
    expect(read("src/components/licensing/ResponsiblePersonField.jsx")).toMatch(/Other…/);
    expect(read("src/lib/licensingItemsData.js")).toMatch(/rpc\("licensing_item_update"/);
  });
  it("the Add item dropdown and the All kinds filter list the new kinds", () => {
    expect(read("src/components/licensing/ItemDialogs.jsx")).toMatch(/KINDS\.map/);
    expect(read("src/pages/Licensing.jsx")).toMatch(/KINDS\.map/);
    expect(read("src/pages/Licensing.jsx")).toMatch(/allStageOptions\(\)/);
  });
});
