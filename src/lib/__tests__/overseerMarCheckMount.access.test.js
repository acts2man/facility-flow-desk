// MAR Check tab mount (Slice 2 step 2): pure rules, the switch reader, and static proofs that the mount adds nothing but the tab.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  visibleCareHomeTabIds, pageOpen, OVERSEER_MAR_CHECK_TAB, OVERSEER_SWITCHED_TAB_IDS, OVERSEER_TAB_IDS, canSeeOverseerTabs,
} from "@/lib/overseerAccess";
import { fetchOverseerRules } from "@/hooks/useOverseerRules";

const ALL = ["overview", "overseer-today", "overseer-walkthrough", "overseer-mar-check", "residents", "staff", "reports", "settings"];
const OVERSEER = { is_overseer: true, resident_pages_open: false, homes: [] };
const LEAD = { is_leadership: true };
const ON = { "page_open.mar_check": "true" };
const OFF = { "page_open.mar_check": "false" };
const ROLES = [
  ["home_overseer", OVERSEER], ["executive_director", LEAD], ["app_manager", LEAD], ["office_manager", null], ["caregiver", null],
  ["home_admin", null], ["home_director", null], ["care_home_staff", null], ["compliance_manager", null], [null, null],
];
const tabs = (role, access, rules, practice = false) => visibleCareHomeTabIds({ role, access, rules, practice, allTabIds: ALL });
const mar = (ids) => ids.filter((i) => i === OVERSEER_MAR_CHECK_TAB);
const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../..", p), "utf8");

describe("pageOpen", () => {
  it("is true only for true / 'true', flat or nested", () => {
    expect(pageOpen(ON, "mar_check")).toBe(true);
    expect(pageOpen({ "page_open.mar_check": true }, "mar_check")).toBe(true);
    expect(pageOpen({ page_open: { mar_check: "true" } }, "mar_check")).toBe(true);
    for (const v of ["false", false, null, undefined, "TRUE", 1, "yes", ""]) expect(pageOpen({ "page_open.mar_check": v }, "mar_check")).toBe(false);
    for (const r of [null, undefined, {}, "x", []]) expect(pageOpen(r, "mar_check")).toBe(false);
    expect(pageOpen(ON, "scorecard")).toBe(false);
  });
});

describe("(1) switch false, or the rules call failing: the tab list is exactly today's", () => {
  it.each(ROLES)("%s", (role, access) => {
    const today = visibleCareHomeTabIds({ role, access, allTabIds: ALL });
    for (const rules of [OFF, {}, null, undefined]) {
      for (const practice of [false, true]) {
        expect(mar(tabs(role, access, rules, practice))).toEqual([]);
        expect(tabs(role, access, rules, practice)).toEqual(visibleCareHomeTabIds({ role, access, practice, allTabIds: ALL }));
      }
    }
    expect(mar(today)).toEqual([]);
  });
  it("the MAR tab id is not in OVERSEER_TAB_IDS, so canSeeOverseerTabs (leadership, maintenance) can never reveal it", () => {
    expect(OVERSEER_TAB_IDS).not.toContain(OVERSEER_MAR_CHECK_TAB);
    expect(canSeeOverseerTabs(LEAD)).toBe(true);
    expect(OVERSEER_SWITCHED_TAB_IDS).toEqual([OVERSEER_MAR_CHECK_TAB, "overseer-scorecard"]); // the scorecard tab is the second switched tab
  });
});

describe("(2) switch true: only the overseer, and nothing else in her list changes", () => {
  it("overseer, real home and Practice", () => {
    const real = tabs("home_overseer", OVERSEER, ON);
    expect(mar(real)).toEqual([OVERSEER_MAR_CHECK_TAB]);
    expect(real.filter((i) => i !== OVERSEER_MAR_CHECK_TAB)).toEqual(tabs("home_overseer", OVERSEER, OFF));
    const prac = tabs("home_overseer", OVERSEER, ON, true);
    expect(mar(prac)).toEqual([OVERSEER_MAR_CHECK_TAB]);
    expect(prac.filter((i) => i !== OVERSEER_MAR_CHECK_TAB)).toEqual(tabs("home_overseer", OVERSEER, OFF, true));
  });
  it("leadership, office manager, caregiver, home admin and every other role never see it", () => {
    for (const [role, access] of ROLES.filter(([r]) => r !== "home_overseer")) expect(mar(tabs(role, access, ON)), String(role)).toEqual([]);
  });
});

describe("fetchOverseerRules (injectable transport)", () => {
  it("returns the rules object, and null for a refusal, a throw, a missing RPC or a malformed answer", async () => {
    expect(await fetchOverseerRules(async () => ({ ok: true, rules: ON }))).toEqual(ON);
    expect(await fetchOverseerRules(async () => ({ ok: false, error: "x" }))).toBeNull();
    expect(await fetchOverseerRules(async () => { throw new Error("boom"); })).toBeNull();
    expect(await fetchOverseerRules(async () => null)).toBeNull();
    expect(await fetchOverseerRules(async () => ({ ok: true }))).toBeNull();
    expect(await fetchOverseerRules(async () => ({ ok: true, rules: "x" }))).toBeNull();
  });
  it("only reads: the one RPC it names is overseer_rules_public", () => {
    const src = read("src/hooks/useOverseerRules.js");
    expect([...src.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1])).toEqual(["overseer_rules_public"]);
    expect(src).not.toMatch(/overseer_rule_set|\.from\(|\.insert\(|\.update\(/);
  });
});

describe("(3) the window and its rules stay in the database; the browser holds no copy", () => {
  it("the screen and its API never mention the window weekday, the late rules or the rule keys", () => {
    for (const f of ["src/components/overseer/marcheck/MarCheckPage.jsx", "src/components/overseer/MarCheckMount.jsx", "src/lib/overseerMarCheckApi.js"]) {
      const src = read(f);
      expect(src, f).not.toMatch(/window_start_weekday|rhythm\.|late1|late2|mar_check_first_week|getDay\(\)/);
    }
  });
  it("the mount calls the existing screen and nothing else", () => {
    const src = read("src/components/overseer/MarCheckMount.jsx");
    expect([...src.matchAll(/import\(([^)]*)\)/g)].map((m) => m[1])).toEqual(['"./marcheck/MarCheckPage"']);
  });
});

describe("(4)/(5) nothing writes money; tasks and alerts come from the one existing submit function", () => {
  const sql = read("supabase/migrations/20261203181000_mar_check.sql");
  it("the MAR migration inserts only into its own tables, task, task_event and system_alert", () => {
    const targets = new Set([...sql.matchAll(/insert\s+into\s+public\.([a-z_]+)/gi)].map((m) => m[1].toLowerCase()));
    const allowed = new Set(["mar_check", "mar_check_resident", "mar_check_issue", "mar_check_notice", "mar_check_item", "task", "task_event", "system_alert"]);
    for (const t of targets) expect(allowed.has(t), t).toBe(true);
    expect(sql).not.toMatch(/(insert\s+into|update|delete\s+from)\s+public\.(accounting_|billing_|payer_|invoice|contractor_payment|check_register|collection_|intercompany)/i);
  });
  it("tasks and the urgent alert are created only inside mar_check_submit", () => {
    const body = sql.slice(sql.indexOf("create or replace function public.mar_check_submit"), sql.indexOf("create or replace function public.mar_check_home_residents"));
    expect((sql.match(/insert\s+into\s+public\.task\s*\(/gi) || []).length).toBe((body.match(/insert\s+into\s+public\.task\s*\(/gi) || []).length);
    expect((sql.match(/insert\s+into\s+public\.system_alert/gi) || []).length).toBe((body.match(/insert\s+into\s+public\.system_alert/gi) || []).length);
  });
  it("the browser side names only the six existing MAR RPCs and touches no table", () => {
    const api = read("src/lib/overseerMarCheckApi.js");
    expect([...api.matchAll(/rpc\("([a-z_]+)"/g)].map((m) => m[1]).sort()).toEqual(
      ["mar_check_get", "mar_check_home_residents", "mar_check_items_list", "mar_check_save", "mar_check_start", "mar_check_submit"]);
    expect(api).not.toMatch(/\.from\(|entities\./);
  });
});

describe("no new route, and no other Slice 2 page is wired", () => {
  it("CareHomeDetail names no leadership report, visit guide or Slice2Mounts", () => {
    const src = read("src/pages/CareHomeDetail.jsx");
    expect(src).not.toMatch(/LeadershipReport|GuidedVisit|Slice2Mounts|showLeadershipReport/); // the Scorecard tab has its own mount test
  });
  it("neither the router nor the route allow-list mentions the MAR check", () => {
    for (const f of ["src/App.jsx", "src/pages.config.js"]) { if (fs.existsSync(path.resolve(__dirname, "../../..", f))) expect(read(f), f).not.toMatch(/mar-check|MarCheck/); }
    expect(read("src/lib/overseerAccess.js").match(/OVERSEER_ROUTE_ALLOW_LIST = Object\.freeze\((\[[^\]]*\])/)[1]).not.toMatch(/mar/i);
  });
});
