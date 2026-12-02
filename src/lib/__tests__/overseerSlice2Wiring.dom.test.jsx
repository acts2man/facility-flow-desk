// @vitest-environment jsdom
// Slice 2 wiring on the real care-home page (SLICE2 contract v1.3 section 7): Scorecard and MAR Check tabs for the overseer on her own home
// or Practice, and the leadership report section inside Reports. The three screens are stubbed with markers that record their props;
// access, rules and the page are real. Also keeps the 1b417af rule: a home that is not hers shows "not assigned" and mounts nothing.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const FA = "11111111-1111-4111-8111-111111111111";
const FB = "22222222-2222-4222-8222-222222222222";
const CH_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CH_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const state = vi.hoisted(() => ({ role: "home_overseer", access: null, rules: null, rulesEnabledArg: [], mounted: [] }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: state.role, actualFunctionalRole: state.role, user: { email: "o@x.test" }, actualUser: { role: "user" } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: state.access }) }));
vi.mock("@/hooks/useOverseerRules", () => ({ useOverseerRules: (o) => { state.rulesEnabledArg.push(o?.enabled); return { loading: false, rules: o?.enabled ? state.rules : null }; } }));
vi.mock("@/components/overseer/Slice2Mounts", () => ({
  ScorecardMount: (p) => { state.mounted.push(["scorecard", p]); return <div data-testid="scorecard">SCORECARD[{String(p.facilityId)}|{String(p.isPractice)}]</div>; },
  MarCheckMount: (p) => { state.mounted.push(["mar", p]); return <div data-testid="marcheck">MAR[{String(p.facilityId)}|{String(p.isPractice)}]</div>; },
  LeadershipReportMount: () => { state.mounted.push(["report", {}]); return <div data-testid="leadership-report">REPORT</div>; },
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/components/ui/SignedImage", () => ({ default: () => null }));
vi.mock("@/components/carehome/operations/FacilityLicensingChips", () => ({ default: () => null }));
vi.mock("@/components/overseer/OverseerHomeTabs", () => ({ default: () => <div data-testid="overseer-tabs" /> }));
vi.mock("@/components/overseer/RepairQueue", () => ({ default: () => null }));
vi.mock("@/components/overseer/MaintenanceGroupSettings", () => ({ default: () => null }));
vi.mock("@/components/carehome/OverviewTab", () => ({ default: ({ careHome }) => <div data-testid="overview">OVERVIEW[{careHome?.name}]</div> }));
for (const p of ["ResidentsTab", "StaffTab", "ScheduleTab", "DailyOpsTab", "IncidentsTab", "PhotosTab", "TimeCardsTab", "ChecklistTab", "AppointmentsTab", "WeeklyWalkthroughTab",
  "FacilityLicensingTab", "TrainingTab", "MealsTab", "StaffAssociationTab", "BlankFormsTab", "FacilityInformationTab", "ToDoTab", "MaintenanceTab", "CareHomeDocumentsTab", "operations/OperationsTab"]) {
  vi.doMock("@/components/carehome/" + p, () => ({ default: () => null }));
}
const CARE_HOMES = {
  [CH_A]: { id: CH_A, name: "Her Home", address: "1 Her St", facility_id: FA },
  [CH_B]: { id: CH_B, name: "Someone Elses Home", address: "9 Other Rd", facility_id: FB },
};
vi.mock("@/api/base44Client", () => {
  const ent = new Proxy({}, { get: (_t, name) => ({
    filter: async (q = {}) => {
      if (name === "CareHome") {
        if (q.id) return CARE_HOMES[q.id] ? [CARE_HOMES[q.id]] : [];
        if (q.facility_id) return Object.values(CARE_HOMES).filter((c) => c.facility_id === q.facility_id);
      }
      if (name === "Facility" && q.id) return [{ id: q.id, name: "Facility" }];
      return [];
    },
    list: async () => [], create: async () => ({}), update: async () => ({}),
  }) });
  return { base44: { entities: ent, auth: { me: async () => ({}) } }, default: { entities: ent } };
});

import CareHomeDetail from "@/pages/CareHomeDetail";

const ON = { "page_open.scorecard": "true", "page_open.mar_check": "true", "page_open.report": "true" };
const OFF = { "page_open.scorecard": "false", "page_open.mar_check": "false", "page_open.report": "false" };
const OVERSEER = { ok: true, is_overseer: true, portal_open: true, practice_access: true, resident_pages_open: false, homes: [{ facility_id: FA, home_number: "5", name: "Her Home" }] };
const LEAD = { ok: true, is_leadership: true, portal_open: true, homes: [] };

async function mount(search) {
  window.history.pushState({}, "", "/care-home" + search);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><MemoryRouter><CareHomeDetail /></MemoryRouter></QueryClientProvider>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}
const button = (host, label) => [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
const click = async (host, label) => { await act(async () => { button(host, label).click(); }); await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const has = (host, id) => !!host.querySelector(`[data-testid="${id}"]`);

beforeEach(() => { state.role = "home_overseer"; state.access = OVERSEER; state.rules = OFF; state.rulesEnabledArg = []; state.mounted = []; });

describe("(a) every switch 'false', or the rules call failing: no new tab for any role", () => {
  const cases = [["home_overseer", OVERSEER], ["executive_director", LEAD], ["caregiver", { ok: true }], ["home_admin", { ok: true }]];
  for (const rules of [OFF, null]) {
    it.each(cases)(`%s, rules ${rules ? "all false" : "failed (null)"}`, async (role, access) => {
      state.role = role; state.access = access; state.rules = rules;
      const { host, unmount } = await mount(`?facility_id=${FA}`);
      expect(button(host, "Scorecard")).toBeUndefined();
      expect(button(host, "MAR Check")).toBeUndefined();
      expect(state.mounted).toEqual([]);
      unmount();
    });
  }
  it("a caregiver and a home admin make no rules request at all", async () => {
    for (const role of ["caregiver", "home_admin"]) {
      state.role = role; state.access = { ok: true }; state.rules = ON; state.rulesEnabledArg = [];
      const { host, unmount } = await mount(`?facility_id=${FA}`);
      expect(state.rulesEnabledArg.every((v) => v === false)).toBe(true);
      expect(button(host, "Scorecard")).toBeUndefined();
      unmount();
    }
  });
});

describe("(b) page_open.scorecard 'true'", () => {
  beforeEach(() => { state.rules = { ...OFF, "page_open.scorecard": "true" }; });
  it("the overseer sees the Scorecard tab on her own home and it mounts with her facility id", async () => {
    const { host, unmount } = await mount(`?facility_id=${FA}`);
    expect(button(host, "Scorecard")).toBeTruthy();
    expect(button(host, "MAR Check")).toBeUndefined();            // that switch is still false
    await click(host, "Scorecard");
    expect(host.textContent).toContain(`SCORECARD[${FA}|false]`);
    unmount();
  });
  it("by ?id= for her own home too", async () => {
    const { host, unmount } = await mount(`?id=${CH_A}`);
    await click(host, "Scorecard");
    expect(host.textContent).toContain(`SCORECARD[${FA}|false]`);
    unmount();
  });
  it("another home's route shows the 'not assigned' decision: no tab, nothing mounted, so no scorecard request", async () => {
    for (const q of [`?facility_id=${FB}`, `?id=${CH_B}`, `?facility_id=${FA}&id=${CH_B}`]) {
      state.mounted = [];
      const { host, unmount } = await mount(q);
      expect(host.textContent, q).toContain("not assigned");
      expect(button(host, "Scorecard"), q).toBeUndefined();
      expect(state.mounted, q).toEqual([]);
      unmount();
    }
  });
  it("Practice: the tab shows and mounts with isPractice true and no facility id", async () => {
    const { host, unmount } = await mount("?practice=1");
    await click(host, "Scorecard");
    expect(host.textContent).toContain("SCORECARD[null|true]");
    unmount();
  });
  it("Practice without practice_access shows nothing of the new tab", async () => {
    state.access = { ...OVERSEER, practice_access: false };
    const { host, unmount } = await mount("?practice=1");
    expect(button(host, "Scorecard")).toBeUndefined();
    expect(state.mounted).toEqual([]);
    unmount();
  });
  it("leadership, a caregiver and a home admin see no Scorecard tab", async () => {
    for (const [role, access] of [["executive_director", LEAD], ["caregiver", { ok: true }], ["home_admin", { ok: true }]]) {
      state.role = role; state.access = access;
      const { host, unmount } = await mount(`?facility_id=${FA}`);
      expect(button(host, "Scorecard"), role).toBeUndefined();
      expect(state.mounted.filter(([k]) => k === "scorecard"), role).toEqual([]);
      unmount();
    }
  });
  it("before her portal opens the tab shows the opening sentence, not the screen", async () => {
    state.access = { ...OVERSEER, portal_open: false, portal_opens_on: "2026-12-14" };
    const { host, unmount } = await mount(`?facility_id=${FA}`);
    await click(host, "Scorecard");
    expect(has(host, "scorecard")).toBe(false);
    expect(host.textContent).toContain("2026-12-14");
    unmount();
  });
});

describe("(d) page_open.mar_check 'true': the same own-home rules", () => {
  beforeEach(() => { state.rules = { ...OFF, "page_open.mar_check": "true" }; });
  it("overseer on her home, on Practice; not on another home; not for leadership or a caregiver", async () => {
    let r = await mount(`?facility_id=${FA}`);
    expect(button(r.host, "Scorecard")).toBeUndefined();
    await click(r.host, "MAR Check");
    expect(r.host.textContent).toContain(`MAR[${FA}|false]`);
    r.unmount();
    r = await mount("?practice=1");
    await click(r.host, "MAR Check");
    expect(r.host.textContent).toContain("MAR[null|true]");
    r.unmount();
    state.mounted = [];
    r = await mount(`?facility_id=${FB}`);
    expect(r.host.textContent).toContain("not assigned");
    expect(button(r.host, "MAR Check")).toBeUndefined();
    expect(state.mounted).toEqual([]);
    r.unmount();
    for (const [role, access] of [["executive_director", LEAD], ["caregiver", { ok: true }]]) {
      state.role = role; state.access = access;
      r = await mount(`?facility_id=${FA}`);
      expect(button(r.host, "MAR Check"), role).toBeUndefined();
      r.unmount();
    }
  });
});

describe("(c) page_open.report 'true': the leadership section inside Reports", () => {
  it("leadership sees it in the Reports tab; the existing report cards are still there", async () => {
    state.role = "executive_director"; state.access = LEAD; state.rules = { ...OFF, "page_open.report": "true" };
    const { host, unmount } = await mount(`?facility_id=${FA}`);
    expect(has(host, "leadership-report")).toBe(false);          // not on the Overview tab
    await click(host, "Reports");
    expect(has(host, "leadership-report")).toBe(true);
    expect(host.textContent).toContain("Daily Summary");
    expect(host.querySelectorAll("[data-testid=overseer-report-section] button, [data-testid=overseer-report-section] input").length).toBe(0);
    unmount();
  });
  it("switch false or rules failed: leadership sees no report section", async () => {
    state.role = "executive_director"; state.access = LEAD;
    for (const rules of [OFF, null]) {
      state.rules = rules;
      const { host, unmount } = await mount(`?facility_id=${FA}`);
      await click(host, "Reports");
      expect(has(host, "leadership-report")).toBe(false);
      expect(host.textContent).toContain("Daily Summary");
      unmount();
    }
  });
  it("the overseer's Reports tab (allow-listed) does not show it, even with the switch on", async () => {
    state.rules = ON;
    const { host, unmount } = await mount(`?facility_id=${FA}`);
    await click(host, "Reports");
    expect(host.textContent).toContain("Daily Summary");
    expect(has(host, "leadership-report")).toBe(false);
    expect(state.mounted.filter(([k]) => k === "report")).toEqual([]);
    unmount();
  });
  it("a caregiver or home admin with the switch on does not see it", async () => {
    state.rules = ON;
    for (const role of ["caregiver", "home_admin"]) {
      state.role = role; state.access = { ok: true };
      const { host, unmount } = await mount(`?facility_id=${FA}`);
      if (button(host, "Reports")) await click(host, "Reports");
      expect(has(host, "leadership-report"), role).toBe(false);
      unmount();
    }
  });
});
