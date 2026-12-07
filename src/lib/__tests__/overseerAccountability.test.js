import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canViewOverseerAccountability, OVERSEER_ACCOUNTABILITY_ROLES, ROLE_NAV_ACCESS } from "@/lib/permissions";
import {
  SECTIONS, NOT_TRACKED_LABEL, NOTHING_FOUND_LABEL, MISSING_SECTION_NOTE, OVERSEER_ACCOUNTABILITY_HEADERS,
  weekStart, addDays, recentWeeks, weekRangeLabel, overseerAccountabilityRpcArgs, groupByOverseer, sectionStatusText,
  daysText, homeText, safeCell, toOverseerAccountabilityExport,
} from "@/lib/overseerAccountability";
import { PLACEMENT_REPORT_TYPES, allowedPlacementReports, resolvePlacementReport } from "@/lib/placementReports";

const root = path.resolve(__dirname, "../../..");
const MIGRATION = "supabase/migrations/20261207034443_overseer_accountability_report.sql";
const sql = fs.readFileSync(path.join(root, MIGRATION), "utf8");
const strip = (t) => t.replace(/--[^\n]*/g, "");   // comments out
const code = strip(sql);

// ── the SQL gate, read from the migration ───────────────────────────────────
function execRoles() {
  const m = sql.match(/array\[([^\]]*)\]\s*\/\*\s*exec_roles\s*\*\//);
  expect(m, "exec_roles array in the migration").toBeTruthy();
  return m[1].split(",").map((s) => s.trim().replace(/^'|'$/g, "")).filter(Boolean);
}
const SQL_ROLES = execRoles();
const ALL_ROLES = [null, ...new Set([...Object.keys(ROLE_NAV_ACCESS), "executive_director", "app_manager", "office_manager", "home_overseer",
  "accounting_manager", "resident_services_coordinator", "placement_agent", "compliance_manager", "home_director", "caregiver", "it_department"])];

describe("can_view_overseer_accountability() matches the screen gate", () => {
  it("the SQL list is exactly the executive seats", () => {
    expect(SQL_ROLES).toEqual(["executive_director", "app_manager"]);
  });
  it("the JS list equals the SQL list, and every role agrees", () => {
    expect([...OVERSEER_ACCOUNTABILITY_ROLES].sort()).toEqual([...SQL_ROLES].sort());
    for (const r of ALL_ROLES) expect(canViewOverseerAccountability(r), String(r)).toBe(SQL_ROLES.includes(r));
  });
  it("an overseer, an office manager, a director and a coordinator cannot run it", () => {
    for (const r of ["home_overseer", "office_manager", "home_director", "resident_services_coordinator", "accounting_manager", "placement_agent", null, undefined])
      expect(canViewOverseerAccountability(r), String(r)).toBe(false);
  });
  it("the database function is executive-gated, read-only, owner-rights and closed to anon", () => {
    expect(code).toMatch(/if not public\.can_view_overseer_accountability\(\) then\s+raise exception[^;]*errcode = '42501'/);
    expect(code).toMatch(/create or replace function public\.overseer_accountability_report[\s\S]*?language plpgsql\s+stable\s+security definer/);
    expect(code).toMatch(/revoke all on function public\.overseer_accountability_report\(date\) from public, anon;/);
    expect(code).toMatch(/revoke all on function public\.can_view_overseer_accountability\(\) from public, anon;/);
    expect(code).toMatch(/revoke all on function public\.overseer_accountability__overseers\(\) from public, anon, authenticated;/);
    expect(code).toMatch(/grant execute on function public\.overseer_accountability_report\(date\) to authenticated;/);
  });
  it("the migration stores nothing and changes no table, policy, trigger or cron job", () => {
    expect(code).not.toMatch(/\b(create|alter|drop)\s+(table|policy|trigger|view|index|schema|extension)\b/i);
    expect(code).not.toMatch(/\b(insert\s+into|update\s+public\.|delete\s+from|truncate)\b/i);
    expect(code).not.toMatch(/cron\./i);
    expect(code).not.toMatch(/\bcurrent_date\b|\bnow\(\)::date\b/);   // Pacific-date rule (CLAUDE.md 3.10)
  });
  it("the exclusions are in the database function", () => {
    expect(code).toContain("'9951dc70-566d-4dca-af54-24f110540de3'::uuid");
    expect(code).toMatch(/c_home\s+constant text := '5'/);
    expect((code.match(/coalesce\(f\.home_number, ''\) <> c_home/g) || []).length).toBe(3);   // walkthroughs, visits, tasks
    expect(code).toContain("coalesce(f.home_number, '') <> $3");                              // extensions
    expect((code.match(/not w\.is_practice/g) || []).length).toBe(2);                         // walkthroughs, visits
  });
  it("does not depend on draft #1422: no static reference to its table, and no write to a hand-deployed function", () => {
    const outsideDynamic = code.replace(/\$q\$[\s\S]*?\$q\$/g, "");
    expect(outsideDynamic).not.toMatch(/task_extension_request(?![^']*')/);   // only inside to_regclass('...') text
    expect(code).toMatch(/to_regclass\('public\.task_extension_request'\)/);
    expect(code).not.toMatch(/task-reminder-sweep|send_email|net\.http|system_alert/);
  });
  it("never counts a not-tracked section: every item set is filtered by its section's reason", () => {
    for (const n of [1, 2, 3, 4]) expect(code).toMatch(new RegExp(`from s${n} where v_nt${n} is null`));
    expect(code).toMatch(/case when g\.nt is not null then 'not_tracked' when i\.ref_id is null then 'none' else 'rows' end/);
  });
});

describe("the picker entry", () => {
  const exec = { functionalRole: "executive_director", platformRole: "admin", additionalRoles: [], tabAccess: [] };
  const mgr = { functionalRole: "app_manager", platformRole: "admin", additionalRoles: [], tabAccess: [] };
  const office = { functionalRole: "office_manager", platformRole: "user", additionalRoles: [], tabAccess: [] };
  const placement = { functionalRole: "placement_agent", platformRole: "user", additionalRoles: [], tabAccess: [] };
  const tabGrant = { functionalRole: "home_director", platformRole: "user", additionalRoles: [], tabAccess: ["Reports"] };

  it("is the last entry, in its own Executive group, and Agent Performance is still the default", () => {
    const e = PLACEMENT_REPORT_TYPES.at(-1);
    expect(e.id).toBe("overseer_accountability");
    expect(e.label).toBe("Overseer accountability");
    expect(e.group).toBe("Executive");
    expect(resolvePlacementReport(null, exec)).toBe("agent_performance");
    expect(resolvePlacementReport("overseer_accountability", exec)).toBe("overseer_accountability");
  });
  it("only the executive seats are offered it, even when others can open Placement Reports", () => {
    for (const a of [exec, mgr]) expect(allowedPlacementReports(a).map((r) => r.id)).toContain("overseer_accountability");
    for (const a of [office, placement, tabGrant]) expect(allowedPlacementReports(a).map((r) => r.id)).not.toContain("overseer_accountability");
    expect(resolvePlacementReport("overseer_accountability", placement)).toBe("agent_performance");   // a pasted ?report= link falls back
  });
  it("the page renders it from the same picker (no new route, no new sidebar item)", () => {
    const page = fs.readFileSync(path.join(root, "src/pages/PlacementReports.jsx"), "utf8");
    expect(page).toMatch(/active\?\.id === "overseer_accountability" && <OverseerAccountabilityReport \/>/);
    const nav = fs.readFileSync(path.join(root, "src/lib/navConfig.js"), "utf8");
    expect(nav).not.toMatch(/overseer[-_ ]accountability/i);
    const routes = fs.readFileSync(path.join(root, "src/AuthenticatedRoutes.jsx"), "utf8");
    expect(routes).not.toMatch(/overseer[-_ ]accountability/i);
  });
});

describe("weeks", () => {
  it("Monday-based, like the database's overseer__week_start", () => {
    expect(weekStart("2026-12-07")).toBe("2026-12-07");   // a Monday
    expect(weekStart("2026-12-13")).toBe("2026-12-07");   // a Sunday belongs to the week before
    expect(weekStart("2026-12-10")).toBe("2026-12-07");
    expect(weekStart("2027-01-01")).toBe("2026-12-28");   // across the year
  });
  it("the picker offers this week first, then older weeks, 7 days apart", () => {
    const w = recentWeeks("2026-12-09", 4);
    expect(w.map((x) => x.value)).toEqual(["2026-12-07", "2026-11-30", "2026-11-23", "2026-11-16"]);
    expect(w[0].label).toBe("This week: Dec 7 - Dec 13, 2026");
    expect(w[1].label).toBe("Nov 30 - Dec 6, 2026");
    expect(weekRangeLabel("2026-12-28")).toBe("Dec 28, 2026 - Jan 3, 2027");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("RPC arguments", () => {
    expect(overseerAccountabilityRpcArgs("2026-12-07")).toEqual({ p_week_start: "2026-12-07" });
    expect(overseerAccountabilityRpcArgs(null)).toEqual({ p_week_start: null });
  });
});

const R = (o) => ({ overseer_id: "o1", overseer_name: "Ana Alvarez", section: "walkthroughs", state: "none", note: "x", home_number: null, home_name: null,
  item: null, item_date: null, days: null, bucket: null, outcome: null, reason: null, detail: null, ref_id: null, ...o });

describe("grouping: four sections per overseer, a gap is never good news", () => {
  const rows = [
    R({ section: "walkthroughs", state: "rows", home_number: "12", home_name: "Twelve Oaks", item: "Weekly walkthrough", item_date: "2026-12-01", days: 6, outcome: "Draft not submitted", reason: "Not recorded", detail: "Started Dec 1", ref_id: "w1", note: null }),
    R({ section: "visits", state: "not_tracked", note: "The guided visit is not switched on yet." }),
    R({ section: "tasks", state: "none", note: "No task due this week was late." }),
    R({ section: "extensions", state: "not_tracked", note: "Extension requests are not live." }),
    R({ overseer_id: "o2", overseer_name: "Ben Brooks", section: "walkthroughs", state: "none", note: "n" }),   // only ONE section returned for Ben
  ];
  const g = groupByOverseer(rows);
  it("one block per overseer, sections in the fixed order", () => {
    expect(g.map((x) => x.name)).toEqual(["Ana Alvarez", "Ben Brooks"]);
    for (const b of g) expect(b.sections.map((s) => s.id)).toEqual(SECTIONS.map((s) => s.id));
  });
  it("states carry through; rows keep their items", () => {
    const a = g[0].sections;
    expect(a.map((s) => s.state)).toEqual(["rows", "not_tracked", "none", "not_tracked"]);
    expect(a[0].items).toHaveLength(1);
    expect(a[1].items).toEqual([]);
  });
  it("a section the function did not return is NOT TRACKED, never an empty 'nothing found'", () => {
    const b = g[1].sections;
    expect(b[0].state).toBe("none");
    for (const s of b.slice(1)) { expect(s.state).toBe("not_tracked"); expect(s.note).toBe(MISSING_SECTION_NOTE); }
  });
  it("not-tracked wins over stray item rows (they are dropped, never shown as a count)", () => {
    const x = groupByOverseer([R({ section: "tasks", state: "not_tracked", note: "w" }), R({ section: "tasks", state: "rows", item: "late", ref_id: "t1" })]);
    expect(x[0].sections[2].state).toBe("not_tracked");
    expect(x[0].sections[2].items).toEqual([]);
  });
  it("status text", () => {
    expect(sectionStatusText(g[0].sections[1])).toBe("Not tracked yet - The guided visit is not switched on yet");
    expect(sectionStatusText(g[0].sections[2])).toBe("Nothing found - No task due this week was late.");
    expect(sectionStatusText(g[0].sections[0])).toBe("1 to review");
    expect(NOT_TRACKED_LABEL).toBe("Not tracked yet");
    expect(sectionStatusText(g[0].sections[1])).not.toMatch(/\b0\b/);
  });
  it("no overseers = no blocks", () => { expect(groupByOverseer([])).toEqual([]); expect(groupByOverseer(null)).toEqual([]); });
  it("day wording", () => {
    expect(daysText("walkthroughs", 1)).toBe("1 day past due");
    expect(daysText("tasks", 9)).toBe("9 days late");
    expect(daysText("extensions", 3)).toBe("moved 3 days");
    expect(daysText("visits", 3)).toBe("");
    expect(daysText("tasks", null)).toBe("");
    expect(homeText({ home_number: "12", home_name: "Twelve Oaks" })).toBe("#12 Twelve Oaks");
    expect(homeText({})).toBe("Home not recorded");
  });
});

describe("export = the rows on screen", () => {
  const g = groupByOverseer([
    R({ section: "walkthroughs", state: "rows", home_number: "12", home_name: "Twelve Oaks", item: "Weekly walkthrough", item_date: "2026-12-01", days: 6, outcome: "Draft not submitted", reason: "=HYPERLINK(\"x\")", detail: "d", ref_id: "w1", note: null }),
    R({ section: "visits", state: "not_tracked", note: "Not switched on." }),
    R({ section: "tasks", state: "none", note: "No task late." }),
    R({ section: "extensions", state: "not_tracked", note: "Extension requests are not live." }),
  ]);
  const out = toOverseerAccountabilityExport(g);
  it("headers and one row per item or per section without items", () => {
    expect(out.headers).toEqual(OVERSEER_ACCOUNTABILITY_HEADERS);
    expect(out.rows).toHaveLength(4);
    for (const r of out.rows) expect(r).toHaveLength(OVERSEER_ACCOUNTABILITY_HEADERS.length);
  });
  it("a not-tracked section exports as 'Not tracked yet' with its reason, never as a count or a blank", () => {
    const v = out.rows.find((r) => r[1] === "Visits needing review");
    expect(v[2]).toBe(NOT_TRACKED_LABEL);
    expect(v[11]).toBe("Not switched on.");
    const t = out.rows.find((r) => r[1] === "Tasks not done on time");
    expect(t[2]).toBe(NOTHING_FOUND_LABEL);
  });
  it("typed text that starts like a formula is made inert", () => {
    expect(out.rows[0][9]).toBe("'=HYPERLINK(\"x\")");
    expect(safeCell("+1")).toBe("'+1");
    expect(safeCell("- x")).toBe("'- x");
    expect(safeCell("@a")).toBe("'@a");
    expect(safeCell("fine")).toBe("fine");
    expect(safeCell(6)).toBe(6);
    expect(safeCell(null)).toBe("");
  });
  it("an empty report exports no rows", () => { expect(toOverseerAccountabilityExport([]).rows).toEqual([]); });
});
