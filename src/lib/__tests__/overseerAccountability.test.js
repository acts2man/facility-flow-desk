import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canViewOverseerAccountability, OVERSEER_ACCOUNTABILITY_ROLES, ROLE_NAV_ACCESS } from "@/lib/permissions";
import {
  SECTIONS, NOT_TRACKED_LABEL, NO_ITEMS_AT_HOME_NOTE, filterGroupsByHome, NOTHING_FOUND_LABEL, MISSING_SECTION_NOTE, OVERSEER_ACCOUNTABILITY_HEADERS,
  weekStart, addDays, recentWeeks, weekRangeLabel, overseerAccountabilityRpcArgs, groupByOverseer, sectionStatusText,
  daysText, homeText, safeCell, toOverseerAccountabilityExport,
} from "@/lib/overseerAccountability";
import { CARE_HOME_REPORT_TYPES, allowedCareHomeReports, resolveCareHomeReport, canOpenAnyCareHomeReport } from "@/lib/careHomeReports";
import { PLACEMENT_REPORT_TYPES, allowedPlacementReports } from "@/lib/placementReports";
import { CARE_HOME_REPORT_EXCLUDED_HOME_NUMBERS } from "@/lib/careHomeReportControls";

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

describe("the Care Home Reports list entry", () => {
  const exec = { functionalRole: "executive_director", platformRole: "admin", additionalRoles: [], tabAccess: [] };
  const mgr = { functionalRole: "app_manager", platformRole: "admin", additionalRoles: [], tabAccess: [] };
  const office = { functionalRole: "office_manager", platformRole: "user", additionalRoles: [], tabAccess: [] };
  const placement = { functionalRole: "placement_agent", platformRole: "user", additionalRoles: [], tabAccess: [] };
  const tabGrant = { functionalRole: "home_director", platformRole: "user", additionalRoles: ["executive_director"], tabAccess: ["Reports"] };

  it("is the first entry, in the Overseer Accountability group, with the SQL function's roles", () => {
    const e = CARE_HOME_REPORT_TYPES[0];
    expect(e.id).toBe("overseer_accountability");
    expect(e.label).toBe("Overseer accountability");
    expect(e.group).toBe("Overseer Accountability");
    expect(e.roles).toEqual(SQL_ROLES);
    expect(CARE_HOME_REPORT_TYPES.map((r) => r.id)).toEqual(["overseer_accountability", "lic501_missing", "walkthrough_timing", "sba_missing"]);   // no empty groups, no placeholder reports
    expect(resolveCareHomeReport(null, exec)).toBe("overseer_accountability");
  });
  it("only the executive seats are offered it; additional roles, tab grants and platform admin do not widen it", () => {
    for (const a of [exec, mgr]) expect(allowedCareHomeReports(a).map((r) => r.id)).toEqual(["overseer_accountability", "lic501_missing", "walkthrough_timing", "sba_missing"]);
    for (const a of [office, placement, tabGrant, { functionalRole: null, platformRole: "admin" }]) {
      expect(allowedCareHomeReports(a).map((r) => r.id)).not.toContain("overseer_accountability");
      expect(resolveCareHomeReport("overseer_accountability", a)).not.toBe("overseer_accountability");   // a pasted ?report= link never opens it
    }
  });
  it("the page and menu item open for exactly the seats that can open a report (same as the SQL gate, every role)", () => {
    for (const role of ALL_ROLES) {
      // The PAGE also opens for Home Directors and Team Leads since 2026-12-30 (Walkthrough timing); this report does not.
      expect(canOpenAnyCareHomeReport(role), String(role)).toBe(SQL_ROLES.includes(role) || ["home_director", "compliance_manager", "office_manager", "accounting_manager", "resident_services_coordinator"].includes(role));   // + SBA report seats (2026-12-31)
      expect(canViewOverseerAccountability(role), String(role)).toBe(SQL_ROLES.includes(role));
    }
  });
  it("is gone from Placement Reports", () => {
    expect(PLACEMENT_REPORT_TYPES.map((r) => r.id)).toEqual(["agent_performance", "former_residents", "placements_payouts"]);
    for (const a of [exec, mgr]) expect(allowedCareHomeReports(a).length).toBe(4);
    expect(allowedCareHomeReports({ functionalRole: "executive_director" }).map((r) => r.id)).not.toEqual(allowedPlacementReports(exec).map((r) => r.id));
    for (const f of ["src/pages/PlacementReports.jsx", "src/lib/placementReports.js"]) {
      expect(fs.readFileSync(path.join(root, f), "utf8")).not.toMatch(/overseer|Executive/i);
    }
  });
  it("the excluded home number list is the migration's c_home", () => {
    const m = sql.match(/c_home\s+constant\s+text\s*:=\s*'([^']*)'/);
    expect(m, "c_home in the migration").toBeTruthy();
    expect(CARE_HOME_REPORT_EXCLUDED_HOME_NUMBERS).toEqual([m[1]]);
  });
});

describe("home picker narrowing", () => {
  const R = (o) => ({ overseer_id: "o1", overseer_name: "Ana", section: "tasks", state: "rows", note: null, home_number: "12", home_name: "A",
    item: "x", item_date: "2026-12-01", days: 2, bucket: "1-7", outcome: "Late", reason: null, detail: null, ref_id: "r" + Math.random(), ...o });
  const groups = () => groupByOverseer([
    R({ ref_id: "t1", home_number: "12" }), R({ ref_id: "t2", home_number: "7" }),
    R({ section: "walkthroughs", state: "none", note: "Nothing unfinished." }),
    R({ section: "visits", state: "not_tracked", note: "Not switched on." }),
    R({ section: "extensions", state: "rows", ref_id: "e1", home_number: "7" }),
  ]);
  it("All Homes returns the input unchanged", () => {
    const g = groups();
    expect(filterGroupsByHome(g, null)).toBe(g);
    expect(filterGroupsByHome(g, "")).toBe(g);
  });
  it("keeps only that home's items, in order, and never adds a row", () => {
    const out = filterGroupsByHome(groups(), "12");
    const tasks = out[0].sections.find((s) => s.id === "tasks");
    expect(tasks.items.map((r) => r.ref_id)).toEqual(["t1"]);
    expect(out[0].sections.reduce((n, s) => n + s.items.length, 0)).toBeLessThanOrEqual(groups()[0].sections.reduce((n, s) => n + s.items.length, 0));
  });
  it("a section narrowed to nothing says so; a not-tracked section stays not tracked, never a count", () => {
    const out = filterGroupsByHome(groups(), "12");
    const ext = out[0].sections.find((s) => s.id === "extensions");
    expect(ext.state).toBe("none");
    expect(ext.note).toBe(NO_ITEMS_AT_HOME_NOTE);
    const visits = out[0].sections.find((s) => s.id === "visits");
    expect(visits.state).toBe("not_tracked");
    expect(sectionStatusText(visits)).toContain(NOT_TRACKED_LABEL);
    expect(out[0].sections.find((s) => s.id === "walkthroughs").state).toBe("none");
  });
  it("the export is built from the narrowed rows", () => {
    const rows = toOverseerAccountabilityExport(filterGroupsByHome(groups(), "12")).rows;
    expect(rows.filter((r) => r[2] === "To review")).toHaveLength(1);
    expect(rows.some((r) => String(r[3]).includes("#7"))).toBe(false);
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
