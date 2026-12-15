// Scorecard tab mount (Slice 2 step 3): pure rules and static proofs that the mount adds nothing but the tab. Built like
// overseerMarCheckMount.access.test.js (the MAR Check tab, #1423).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  visibleCareHomeTabIds, pageOpen, OVERSEER_SCORECARD_TAB, OVERSEER_MAR_CHECK_TAB, OVERSEER_SWITCHED_TAB_IDS, OVERSEER_SWITCHED_TAB_PAGES,
  OVERSEER_TAB_IDS, canSeeOverseerTabs,
} from "@/lib/overseerAccess";

const ALL = ["overview", "overseer-today", "overseer-walkthrough", "overseer-mar-check", "overseer-scorecard", "residents", "staff", "reports", "settings"];
const OVERSEER = { is_overseer: true, resident_pages_open: false, homes: [] };
const LEAD = { is_leadership: true };
const SC_ON = { "page_open.scorecard": "true" };
const SC_OFF = { "page_open.scorecard": "false" };
const MAR_ON = { "page_open.mar_check": "true" };
const ROLES = [
  ["home_overseer", OVERSEER], ["executive_director", LEAD], ["app_manager", LEAD], ["office_manager", null], ["caregiver", null],
  ["home_admin", null], ["home_director", null], ["care_home_staff", null], ["compliance_manager", null], [null, null],
];
const tabs = (role, access, rules, practice = false) => visibleCareHomeTabIds({ role, access, rules, practice, allTabIds: ALL });
const sc = (ids) => ids.filter((i) => i === OVERSEER_SCORECARD_TAB);
const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../..", p), "utf8");

describe("the switch is page_open.scorecard", () => {
  it("maps the tab to 'scorecard' and reads only that key", () => {
    expect(OVERSEER_SWITCHED_TAB_PAGES[OVERSEER_SCORECARD_TAB]).toBe("scorecard");
    expect(pageOpen(SC_ON, "scorecard")).toBe(true);
    expect(pageOpen(MAR_ON, "scorecard")).toBe(false);
    expect(pageOpen(SC_ON, "mar_check")).toBe(false);
    for (const v of ["false", false, null, undefined, "TRUE", 1, "yes", ""]) expect(pageOpen({ "page_open.scorecard": v }, "scorecard")).toBe(false);
  });
});

describe("(1) switch false, or the rules call failing: the tab list is exactly today's", () => {
  it.each(ROLES)("%s", (role, access) => {
    for (const rules of [SC_OFF, {}, null, undefined]) {
      for (const practice of [false, true]) {
        expect(sc(tabs(role, access, rules, practice))).toEqual([]);
        expect(tabs(role, access, rules, practice)).toEqual(visibleCareHomeTabIds({ role, access, practice, allTabIds: ALL }));
      }
    }
  });
  it("the tab id is not in OVERSEER_TAB_IDS, so canSeeOverseerTabs (leadership, maintenance) can never reveal it", () => {
    expect(OVERSEER_TAB_IDS).not.toContain(OVERSEER_SCORECARD_TAB);
    expect(canSeeOverseerTabs(LEAD)).toBe(true);
    expect(OVERSEER_SWITCHED_TAB_IDS).toContain(OVERSEER_SCORECARD_TAB);
  });
});

describe("(2) switch true: only the overseer, and nothing else in her list changes", () => {
  it("overseer, real home and Practice", () => {
    for (const practice of [false, true]) {
      const on = tabs("home_overseer", OVERSEER, SC_ON, practice);
      expect(sc(on)).toEqual([OVERSEER_SCORECARD_TAB]);
      expect(on.filter((i) => i !== OVERSEER_SCORECARD_TAB)).toEqual(tabs("home_overseer", OVERSEER, SC_OFF, practice));
    }
  });
  it("the two switches are independent", () => {
    expect(tabs("home_overseer", OVERSEER, SC_ON)).not.toContain(OVERSEER_MAR_CHECK_TAB);
    expect(tabs("home_overseer", OVERSEER, MAR_ON)).not.toContain(OVERSEER_SCORECARD_TAB);
    const both = tabs("home_overseer", OVERSEER, { ...SC_ON, ...MAR_ON });
    expect(both).toContain(OVERSEER_MAR_CHECK_TAB);
    expect(both).toContain(OVERSEER_SCORECARD_TAB);
  });
  it("leadership, office manager, caregiver, home admin and every other role never see it", () => {
    for (const [role, access] of ROLES.filter(([r]) => r !== "home_overseer")) expect(sc(tabs(role, access, SC_ON)), String(role)).toEqual([]);
  });
});

describe("the mount calls the existing screen and nothing else", () => {
  it("lazy-imports only ./scorecard/ScorecardPage", () => {
    const src = read("src/components/overseer/ScorecardMount.jsx");
    expect([...src.matchAll(/import\(([^)]*)\)/g)].map((m) => m[1])).toEqual(['"./scorecard/ScorecardPage"']);
    const code = src.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    expect(code).not.toMatch(/page_open|useOverseerRules|\.rpc\(|\.from\(/);
  });
  it("the browser side names only the scorecard RPCs and the switch reader, and touches no table", () => {
    const api = read("src/lib/overseerScorecardApi.js");
    expect([...api.matchAll(/rpc\("([a-z_]+)"/g)].map((m) => m[1]).sort()).toEqual(
      ["overseer_rules_public", "scorecard_get", "scorecard_items_list", "scorecard_save", "scorecard_start", "scorecard_submit"]);
    expect(api).not.toMatch(/\.from\(|entities\./);
  });
});

describe("no new route, and no other Slice 2 page is wired", () => {
  it("CareHomeDetail wires the Scorecard mount once per layout (home and Practice), and no report or visit guide", () => {
    const src = read("src/pages/CareHomeDetail.jsx");
    expect((src.match(/scorecardScreen\(/g) || []).length).toBe(2); // the Practice call + the real-home call
    expect(src).not.toMatch(/LeadershipReport|GuidedVisit|Slice2Mounts|showLeadershipReport/);
  });
  it("neither the router nor the route allow-list mentions the scorecard", () => {
    for (const f of ["src/App.jsx", "src/pages.config.js"]) { if (fs.existsSync(path.resolve(__dirname, "../../..", f))) expect(read(f), f).not.toMatch(/scorecard/i); }
    expect(read("src/lib/overseerAccess.js").match(/OVERSEER_ROUTE_ALLOW_LIST = Object\.freeze\((\[[^\]]*\])/)[1]).not.toMatch(/scorecard/i);
  });
});
