// Pure rules for the Slice 2 tabs and the leadership report section (SLICE2 contract v1.3 section 7).
import { describe, it, expect } from "vitest";
import {
  visibleCareHomeTabIds, pageOpen, canSeeLeadershipReport, OVERSEER_SCORECARD_TAB, OVERSEER_MAR_CHECK_TAB,
  OVERSEER_SLICE2_TAB_IDS, OVERSEER_TAB_IDS, canSeeOverseerTabs,
} from "@/lib/overseerAccess";
import { fetchOverseerRules } from "@/hooks/useOverseerRules";

const ALL = ["overview", "overseer-today", "overseer-walkthrough", "overseer-scorecard", "overseer-mar-check", "residents", "staff", "reports", "settings"];
const OVERSEER = { is_overseer: true, resident_pages_open: false, homes: [] };
const LEAD = { is_leadership: true };
const ON = { "page_open.scorecard": "true", "page_open.mar_check": "true", "page_open.report": "true" };
const OFF = { "page_open.scorecard": "false", "page_open.mar_check": "false", "page_open.report": "false" };
const ROLES = [
  ["home_overseer", OVERSEER], ["executive_director", LEAD], ["app_manager", LEAD], ["caregiver", null], ["home_admin", null],
  ["home_director", null], ["care_home_staff", null], ["compliance_manager", null], [null, null],
];
const tabs = (role, access, rules, practice = false) => visibleCareHomeTabIds({ role, access, rules, practice, allTabIds: ALL });
const slice2 = (ids) => ids.filter((i) => OVERSEER_SLICE2_TAB_IDS.includes(i));

describe("pageOpen", () => {
  it("is true only for true / 'true', flat or nested", () => {
    expect(pageOpen({ "page_open.scorecard": "true" }, "scorecard")).toBe(true);
    expect(pageOpen({ "page_open.scorecard": true }, "scorecard")).toBe(true);
    expect(pageOpen({ page_open: { scorecard: "true" } }, "scorecard")).toBe(true);
    for (const v of ["false", false, null, undefined, "TRUE", 1, "yes", ""]) expect(pageOpen({ "page_open.scorecard": v }, "scorecard")).toBe(false);
    for (const r of [null, undefined, {}, "x", []]) expect(pageOpen(r, "scorecard")).toBe(false);
    expect(pageOpen({ "page_open.scorecard": "true" }, "report")).toBe(false);
  });
});

describe("(a) every switch 'false', or the rules call failing: no Slice 2 tab for any role", () => {
  it.each(ROLES)("%s", (role, access) => {
    for (const rules of [OFF, {}, null, undefined]) {
      for (const practice of [false, true]) expect(slice2(tabs(role, access, rules, practice))).toEqual([]);
    }
  });
  it("the tab list is identical to the one without any rules argument", () => {
    for (const [role, access] of ROLES) expect(tabs(role, access, OFF)).toEqual(visibleCareHomeTabIds({ role, access, allTabIds: ALL }));
  });
  it("the two Slice 2 ids are not in OVERSEER_TAB_IDS, so canSeeOverseerTabs cannot reveal them", () => {
    for (const id of OVERSEER_SLICE2_TAB_IDS) expect(OVERSEER_TAB_IDS).not.toContain(id);
    expect(canSeeOverseerTabs(LEAD)).toBe(true);
  });
});

describe("(b) and (d) switches on: only the overseer sees Scorecard and MAR Check", () => {
  it("overseer, real home and Practice, sees both; the existing allow-list is unchanged", () => {
    const real = tabs("home_overseer", OVERSEER, ON);
    expect(slice2(real).sort()).toEqual([OVERSEER_MAR_CHECK_TAB, OVERSEER_SCORECARD_TAB].sort());
    expect(real.filter((i) => !OVERSEER_SLICE2_TAB_IDS.includes(i))).toEqual(tabs("home_overseer", OVERSEER, OFF));
    expect(slice2(tabs("home_overseer", OVERSEER, ON, true)).sort()).toEqual([OVERSEER_MAR_CHECK_TAB, OVERSEER_SCORECARD_TAB].sort());
  });
  it("each switch opens only its own tab", () => {
    expect(slice2(tabs("home_overseer", OVERSEER, { "page_open.scorecard": "true" }))).toEqual([OVERSEER_SCORECARD_TAB]);
    expect(slice2(tabs("home_overseer", OVERSEER, { "page_open.mar_check": "true" }))).toEqual([OVERSEER_MAR_CHECK_TAB]);
  });
  it("leadership, caregiver, home admin and every other role never see them", () => {
    for (const [role, access] of ROLES.filter(([r]) => r !== "home_overseer")) expect(slice2(tabs(role, access, ON))).toEqual([]);
  });
});

describe("(c) the leadership report section", () => {
  it("only leadership, only when the switch is true, never the overseer", () => {
    expect(canSeeLeadershipReport({ role: "executive_director", access: LEAD, rules: ON })).toBe(true);
    expect(canSeeLeadershipReport({ role: "executive_director", access: LEAD, rules: OFF })).toBe(false);
    expect(canSeeLeadershipReport({ role: "executive_director", access: LEAD, rules: null })).toBe(false);
    expect(canSeeLeadershipReport({ role: "home_overseer", access: OVERSEER, rules: ON })).toBe(false);
    expect(canSeeLeadershipReport({ role: "home_overseer", access: { ...OVERSEER, is_leadership: true }, rules: ON })).toBe(false);
    for (const role of ["caregiver", "home_admin", "home_director", null]) expect(canSeeLeadershipReport({ role, access: null, rules: ON })).toBe(false);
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
});
