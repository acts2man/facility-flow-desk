// The leadership "Scorecards" tab on the care home page: who sees it, and when. Pure rules, no browser.
import { describe, it, expect } from "vitest";
import {
  LEADERSHIP_SCORECARD_TAB, OVERSEER_SCORECARD_TAB, canSeeLeadershipScorecardTab, needsOverseerRules, visibleCareHomeTabIds,
} from "@/lib/overseerAccess";

const ALL = ["overview", "staff", OVERSEER_SCORECARD_TAB, LEADERSHIP_SCORECARD_TAB];
const LEAD = { ok: true, is_leadership: true };
const OVR = { ok: true, is_overseer: true, is_leadership: false };
const ON = { "page_open.report": "true" };
const OFF = { "page_open.report": "false" };
const ids = (role, access, rules) => visibleCareHomeTabIds({ role, access, practice: false, allTabIds: ALL, rules });

describe("leadership Scorecards tab", () => {
  for (const role of ["compliance_manager", "home_director", "executive_director", "app_manager"]) {
    it(`${role}: shown with the switch on, hidden when off, missing or null`, () => {
      expect(ids(role, LEAD, ON)).toContain(LEADERSHIP_SCORECARD_TAB);
      expect(ids(role, LEAD, OFF)).not.toContain(LEADERSHIP_SCORECARD_TAB);
      expect(ids(role, LEAD, {})).not.toContain(LEADERSHIP_SCORECARD_TAB);
      expect(ids(role, LEAD, null)).not.toContain(LEADERSHIP_SCORECARD_TAB);
    });
  }
  it("page switch accepts the boolean true too, and nothing else loose", () => {
    expect(ids("home_director", LEAD, { "page_open.report": true })).toContain(LEADERSHIP_SCORECARD_TAB);
    expect(ids("home_director", LEAD, { "page_open.report": "yes" })).not.toContain(LEADERSHIP_SCORECARD_TAB);
  });
  for (const role of ["caregiver", "home_admin", "accounting_manager", "placement_agent", "office_manager", "it_department", null]) {
    it(`${role}: never, even with the switch on and a leadership-looking access`, () => {
      expect(ids(role, { ok: true, is_leadership: false }, ON)).not.toContain(LEADERSHIP_SCORECARD_TAB);
      expect(ids(role, null, ON)).not.toContain(LEADERSHIP_SCORECARD_TAB);
    });
  }
  it("an overseer never gets it, whatever the switch says", () => {
    expect(ids("home_overseer", OVR, ON)).not.toContain(LEADERSHIP_SCORECARD_TAB);
    expect(ids("home_overseer", { ...OVR, is_leadership: true }, ON)).not.toContain(LEADERSHIP_SCORECARD_TAB);
    expect(canSeeLeadershipScorecardTab({ role: "home_overseer", access: { is_leadership: true }, rules: ON })).toBe(false);
  });
  it("the overseer's own Scorecard tab rule is unchanged by this tab", () => {
    expect(ids("home_overseer", OVR, { "page_open.scorecard": "true", ...ON })).toContain(OVERSEER_SCORECARD_TAB);
    expect(ids("home_overseer", OVR, { "page_open.report": "true" })).not.toContain(OVERSEER_SCORECARD_TAB);
    expect(ids("executive_director", LEAD, { "page_open.scorecard": "true", ...ON })).not.toContain(OVERSEER_SCORECARD_TAB);
  });
  it("rules are requested only for an overseer or a leadership login", () => {
    expect(needsOverseerRules({ role: "home_overseer", access: OVR })).toBe(true);
    expect(needsOverseerRules({ role: "executive_director", access: LEAD })).toBe(true);
    expect(needsOverseerRules({ role: "caregiver", access: { ok: true } })).toBe(false);
    expect(needsOverseerRules({ role: "home_admin", access: null })).toBe(false);
    expect(needsOverseerRules({})).toBe(false);
  });
});
