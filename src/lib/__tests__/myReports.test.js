// My Reports (stage 1): the gate, the pure helpers, and static proofs about the files this feature owns.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  MY_REPORTS_PAGE, OVERSEER_SWITCHED_TAB_PAGES, canSeeMyReports, visibleCareHomeTabIds, OVERSEER_EXISTING_TAB_IDS,
} from "@/lib/overseerAccess";
import { MY_REPORTS_FUNCTIONS } from "@/lib/myReportsApi";
import { REPORT_FUNCTIONS } from "@/lib/overseerReportApi";
import { ALL_HOMES, facilityArg, fmtMinutes, homeLabel, myReportsWeekOptions, sectionOf, weekRangeText } from "@/lib/myReports";

const read = (f) => fs.readFileSync(f, "utf8");
const MIGRATION = "supabase/migrations/20261212190800_overseer_my_reports.sql";
const CLIENT_FILES = [
  "src/lib/myReports.js", "src/lib/myReportsApi.js", "src/components/overseer/MyReportsMount.jsx",
  "src/components/overseer/myreports/MyReports.jsx",
];
const OWNED = [
  "src/lib/myReports.js", "src/lib/myReportsApi.js", "src/components/overseer/MyReportsMount.jsx",
  "src/components/overseer/myreports/MyReports.jsx", MIGRATION,
  "supabase/rollbacks/20261212190800_rollback_overseer_my_reports.sql",
  "src/lib/__tests__/myReports.test.js", "src/lib/__tests__/myReports.dom.test.jsx",
];

describe("gate: canSeeMyReports", () => {
  const ON = { "page_open.my_reports": "true" };
  it("overseer with the switch 'true' (flat key, nested object, boolean true)", () => {
    expect(canSeeMyReports({ role: "home_overseer", rules: ON })).toBe(true);
    expect(canSeeMyReports({ role: "home_overseer", rules: { page_open: { my_reports: "true" } } })).toBe(true);
    expect(canSeeMyReports({ role: "home_overseer", rules: { "page_open.my_reports": true } })).toBe(true);
  });
  it("the shipped value, a missing switch, a missing rules object and odd values all stay closed", () => {
    for (const rules of [{ "page_open.my_reports": "false" }, {}, null, undefined, { "page_open.my_reports": "yes" }, { "page_open.my_reports": 1 }]) {
      expect(canSeeMyReports({ role: "home_overseer", rules })).toBe(false);
    }
  });
  it("nobody else sees it, even with the switch on", () => {
    for (const role of [null, "executive_director", "app_manager", "home_director", "compliance_manager", "office_manager", "accounting_manager", "caregiver", "placement_agent"]) {
      expect(canSeeMyReports({ role, rules: ON }), String(role)).toBe(false);
    }
  });
  it("another page's switch does not open it", () => {
    expect(canSeeMyReports({ role: "home_overseer", rules: { "page_open.report": "true", "page_open.scorecard": "true" } })).toBe(false);
  });
  it("it is a page switch, not a tab: no new tab id, the Reports tab is still on her allow-list, and the tab list does not change with the switch", () => {
    expect(MY_REPORTS_PAGE).toBe("my_reports");
    expect(Object.values(OVERSEER_SWITCHED_TAB_PAGES)).not.toContain("my_reports");
    expect(OVERSEER_EXISTING_TAB_IDS).toContain("reports");
    const all = ["overview", "reports", "documents", "overseer-today", "overseer-walkthrough", "overseer-mar-check", "overseer-scorecard", "leadership-scorecard"];
    const access = { is_overseer: true, portal_open: true, homes: [] };
    const off = visibleCareHomeTabIds({ role: "home_overseer", access, allTabIds: all, rules: { "page_open.my_reports": "false" } });
    const on = visibleCareHomeTabIds({ role: "home_overseer", access, allTabIds: all, rules: { "page_open.my_reports": "true" } });
    expect(on).toEqual(off);
    expect(on).toContain("reports");
  });
});

describe("helpers", () => {
  it("week options run from this week back to the start week, never past either end", () => {
    expect(myReportsWeekOptions("2026-12-07", "2026-12-12")).toEqual(["2026-12-07"]);
    expect(myReportsWeekOptions("2026-12-07", "2026-12-23")).toEqual(["2026-12-21", "2026-12-14", "2026-12-07"]);
    expect(myReportsWeekOptions(null, "2026-12-23")).toEqual(["2026-12-21"]);
    expect(myReportsWeekOptions("garbage", "2026-12-23")).toEqual(["2026-12-21"]);
    // a start week after this week (rule set ahead of time) still offers this week rather than nothing
    expect(myReportsWeekOptions("2027-01-04", "2026-12-23")).toEqual(["2026-12-21"]);
  });
  it("week range text", () => {
    expect(weekRangeText("2026-12-07")).toBe("Mon, Dec 7 - Sun, Dec 13");
    expect(weekRangeText(null)).toBe("");
  });
  it("a section with a missing or odd shape is 'not tracked', never zero rows", () => {
    for (const bad of [undefined, null, {}, { state: "weird" }, "x"]) {
      expect(sectionOf({ tasks: bad }, "tasks").state).toBe("not_tracked");
    }
    expect(sectionOf({ tasks: { state: "none", note: "n" } }, "tasks")).toEqual({ state: "none", note: "n", rows: [] });
    expect(sectionOf({ tasks: { state: "rows", rows: [{ a: 1 }] } }, "tasks").rows).toHaveLength(1);
  });
  it("home choice, labels and minutes", () => {
    expect(facilityArg(ALL_HOMES)).toBeNull();
    expect(facilityArg(null)).toBeNull();
    expect(facilityArg("abc")).toBe("abc");
    expect(homeLabel({ home_number: "7", name: "Maple" })).toBe("#7 Maple");
    expect(homeLabel({})).toBe("Home");
    expect([0, 45, 60, 65, 120].map(fmtMinutes)).toEqual(["0 min", "45 min", "1 h", "1 h 5 min", "2 h"]);
    expect(fmtMinutes(null)).toBe("-");
    expect(fmtMinutes(-3)).toBe("-");
  });
});

describe("API module: one own read function, scorecards only through the existing report API, no write", () => {
  it("names exactly one function itself and no scorecard function at all", () => {
    expect(MY_REPORTS_FUNCTIONS).toEqual(["overseer_my_reports"]);
    const src = read("src/lib/myReportsApi.js");
    const named = [...src.matchAll(/["'`]((?:scorecard|overseer|walkthrough|mar_check|task)_[a-z_]+)["'`]/g)].map((m) => m[1]);
    for (const n of new Set(named)) expect(MY_REPORTS_FUNCTIONS).toContain(n);
    expect(src).not.toMatch(/scorecard_[a-z_]+/);
    expect(src).not.toMatch(/\.from\s*\(|\.insert\s*\(|\.update\s*\(|\.upsert\s*\(|\.delete\s*\(|scorecard_(save|submit|start|carry)/);
  });
  it("the existing report API still lists exactly its three names (this feature did not widen it)", () => {
    expect(REPORT_FUNCTIONS).toEqual(["scorecard_week_overview", "scorecard_get", "scorecard_list_for_home"]);
    expect(read("src/lib/overseerReportApi.js")).not.toMatch(/overseer_my_reports/);
  });
  it("the screen files call no database directly and import only allowed lib modules", () => {
    for (const f of ["src/components/overseer/myreports/MyReports.jsx", "src/components/overseer/MyReportsMount.jsx"]) {
      const s = read(f);
      expect(s, f).not.toMatch(/\.rpc\s*\(|supabase|fetch\s*\(|<textarea|<Textarea|<form\b|onSubmit/i);
      for (const m of s.matchAll(/from\s+["']@\/lib\/([^"']+)["']/g)) expect(["myReportsApi", "myReports"], f).toContain(m[1]);
      expect(s, f).not.toMatch(/scorecard_[a-z_]+/);
    }
  });
});

describe("static: the files this feature owns", () => {
  it("no 14-digit stamp in a client file (a test names the migration file, so tests are left out)", () => {
    for (const f of CLIENT_FILES) expect(read(f), f).not.toMatch(/(?<!\d)\d{14}(?!\d)/);
  });
  it("the owner's full name never appears in any owned file", () => {
    for (const f of OWNED) expect(read(f), f).not.toMatch(new RegExp("troy\\s+" + "johnson", "i"));
  });
  it("the migration ships the switch untouched, the function read-only, owner-rights with public and anon revoked", () => {
    const m = read(MIGRATION);
    const stmts = m.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(stmts).not.toMatch(/page_open/);                          // the switch is never written (comments aside)
    expect(m).not.toMatch(/\b(insert\s+into|update\s+public\.|delete\s+from)\s+(?!public\.overseer_rule)/i);
    expect(m).toMatch(/security definer/i);
    expect(m).toMatch(/\bstable\b/i);
    expect(m).toMatch(/revoke all on function public\.overseer_my_reports\(date, uuid, boolean\) from public/i);
    expect(m).toMatch(/revoke all on function public\.overseer_my_reports\(date, uuid, boolean\) from anon/i);
    expect(m).toMatch(/grant execute on function public\.overseer_my_reports\(date, uuid, boolean\) to authenticated, service_role/i);
    expect(m).toMatch(/overseer__is_overseer\(\)/);
    expect(m).toMatch(/overseer__my_homes\(\)/);
  });
  it("an infinite week date answers 'not tracked' with real dates, never 'none' (+infinity = not started yet, -infinity = before the start week)", () => {
    const m = read(MIGRATION);
    const code = m.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    // both infinite dates are handled BEFORE the normal Monday-week computation, which has no answer for them
    const iPlus = code.indexOf("p_week_start = 'infinity'::date");
    const iMinus = code.indexOf("p_week_start = '-infinity'::date");
    const iNormal = code.indexOf("overseer__week_start(coalesce(p_week_start, v_today))");
    expect(iPlus).toBeGreaterThan(-1);
    expect(iMinus).toBeGreaterThan(iPlus);
    expect(iNormal).toBeGreaterThan(iMinus);
    // +infinity lands after the current week, -infinity before the start week, so the two existing not_tracked notes apply
    expect(code).toMatch(/p_week_start = 'infinity'::date then\s+v_week := v_cur \+ 7;/);
    expect(code).toMatch(/p_week_start = '-infinity'::date then\s+v_week := public\.overseer__week_start\(v_floor\) - 7;/);
    expect(code).toMatch(/if v_week < public\.overseer__week_start\(v_floor\) then/);
    expect(code).toMatch(/elsif v_week > v_cur then/);
    // and the live proof carries both cases
    const proof = read("supabase/tests/overseer_my_reports/01_live_rolled_back_proof.sql");
    expect(proof).toMatch(/'infinity'::date/);
    expect(proof).toMatch(/'-infinity'::date/);
  });
  it("the migration never names a scorecard table or scoring function (scorecards are read only through the existing function)", () => {
    expect(read(MIGRATION)).not.toMatch(/\bfrom\s+public\.scorecard|\bjoin\s+public\.scorecard|scorecard_(save|submit|start|carry)/i);
  });
  it("the rollback drops the function and the rule row, and leaves the page switch alone", () => {
    const r = read("supabase/rollbacks/20261212190800_rollback_overseer_my_reports.sql");
    expect(r).toMatch(/drop function if exists public\.overseer_my_reports\(date, uuid, boolean\)/);
    expect(r).toMatch(/delete from public\.overseer_rule where key = 'my_reports_start_week'/);
    expect(r.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n")).not.toMatch(/page_open/);
  });
  it("the care-home page swaps the Reports body only through the gate, and the old tab is still the fallback", () => {
    const s = read("src/pages/CareHomeDetail.jsx");
    expect(s).toMatch(/canSeeMyReports\(\{ role: functionalRole, rules: overseerRules \}\)/);
    expect(s).toMatch(/<MyReportsMount facilityId=\{resolvedFacilityId\} \/>\s*:\s*<ReportsTab careHome=\{resolved\} \/>/);
  });
});

describe("the care-home files (care-home-files) lock is not loosened", () => {
  it("no owned file (tests aside) mentions care-home-files or the overseer lock helpers", () => {
    for (const f of OWNED.filter((x) => !x.includes("__tests__"))) expect(read(f), f).not.toMatch(/care-home-files|care_home_file|overseer_lock_applies/);
  });
});
