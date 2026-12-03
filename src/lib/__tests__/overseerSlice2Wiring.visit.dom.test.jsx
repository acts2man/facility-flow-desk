// @vitest-environment jsdom
// Guided visit mount (SLICE2 contract v1.5 section 10, addendum V1): the overseer's walkthrough entry is GuidedVisit instead of WalkthroughForm
// only when page_open.visit_guide is 'true'; overseers only; the choice is kept while a form is open; a missing GuidedVisit.jsx falls back
// to WalkthroughForm. Three levels: the pure rule, the entry component (GuidedVisit injected), and the real care-home page with the real
// OverseerToday / OverseerHomeTabs (entry stubbed with a marker that records the `guided` prop it receives).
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

const state = vi.hoisted(() => ({ role: "home_overseer", access: null, rules: null, loading: false, entries: [] }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: state.role, actualFunctionalRole: state.role, user: { email: "o@x.test" }, actualUser: { role: "user" } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: state.access }) }));
vi.mock("@/hooks/useOverseerRules", () => ({ useOverseerRules: () => ({ loading: state.loading, rules: state.rules }) }));
vi.mock("@/components/overseer/WalkthroughForm", () => ({ default: (p) => <div data-testid="walkthrough-form">FORM[{String(p.facilityId)}|{String(p.isPractice)}]</div> }));
vi.mock("@/components/overseer/Slice2Mounts", () => ({
  ScorecardMount: () => null, MarCheckMount: () => null, LeadershipReportMount: () => null,
  WalkthroughEntry: (p) => { state.entries.push(p); return <div data-testid="entry">ENTRY[guided={String(p.guided)}|{String(p.facilityId)}|{String(p.isPractice)}]</div>; },
}));
vi.mock("@/lib/overseerPortalApi", () => ({
  overseerToday: async () => ({ ok: true, homes: [], tasks: [] }),
  listForHome: async () => ({ ok: true, walkthroughs: [] }),
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/components/ui/SignedImage", () => ({ default: () => null }));
vi.mock("@/components/carehome/operations/FacilityLicensingChips", () => ({ default: () => null }));
vi.mock("@/components/overseer/RepairQueue", () => ({ default: () => null }));
vi.mock("@/components/overseer/MaintenanceGroupSettings", () => ({ default: () => null }));
vi.mock("@/components/carehome/OverviewTab", () => ({ default: () => <div /> }));
for (const p of ["ResidentsTab", "StaffTab", "ScheduleTab", "DailyOpsTab", "IncidentsTab", "PhotosTab", "TimeCardsTab", "ChecklistTab", "AppointmentsTab", "WeeklyWalkthroughTab",
  "FacilityLicensingTab", "TrainingTab", "MealsTab", "StaffAssociationTab", "BlankFormsTab", "FacilityInformationTab", "ToDoTab", "MaintenanceTab", "ReportsTab", "CareHomeDocumentsTab", "operations/OperationsTab"]) {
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
      return [];
    },
    list: async () => [], create: async () => ({}), update: async () => ({}),
  }) });
  return { base44: { entities: ent, auth: { me: async () => ({}) } }, default: { entities: ent } };
});

import CareHomeDetail from "@/pages/CareHomeDetail";
import { guidedVisitFor } from "@/lib/overseerAccess";
import WalkthroughEntryView from "@/components/overseer/WalkthroughEntryView";


const ON = { "page_open.visit_guide": "true" };
const OFF = { "page_open.visit_guide": "false" };
const OVERSEER = { ok: true, is_overseer: true, portal_open: true, practice_access: true, resident_pages_open: false, homes: [{ facility_id: FA, home_number: "5", name: "Her Home" }] };
const LEAD = { ok: true, is_leadership: true, portal_open: true, homes: [] };

async function mount(node) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(node); });
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  return { host, root, unmount: () => { act(() => root.unmount()); host.remove(); } };
}
async function page(search) {
  window.history.pushState({}, "", "/care-home" + search);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return mount(<QueryClientProvider client={qc}><MemoryRouter><CareHomeDetail /></MemoryRouter></QueryClientProvider>);
}
const button = (host, label) => [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
const click = async (host, label) => { await act(async () => { button(host, label).click(); }); await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const lastGuided = () => state.entries.at(-1)?.guided;

beforeEach(() => { state.role = "home_overseer"; state.access = OVERSEER; state.rules = OFF; state.loading = false; state.entries = []; });

describe("guidedVisitFor (pure rule)", () => {
  it("true only for the overseer with the switch 'true'", () => {
    expect(guidedVisitFor({ role: "home_overseer", rules: ON })).toBe(true);
    expect(guidedVisitFor({ role: "home_overseer", rules: { "page_open.visit_guide": true } })).toBe(true);
    for (const rules of [OFF, {}, null, undefined, { "page_open.visit_guide": "TRUE" }]) expect(guidedVisitFor({ role: "home_overseer", rules })).toBe(false);
  });
  it("leadership and every other role are false even with the switch on", () => {
    for (const role of ["executive_director", "app_manager", "home_director", "compliance_manager", "caregiver", "home_admin", null]) {
      expect(guidedVisitFor({ role, rules: ON }), String(role)).toBe(false);
    }
  });
  it("null while the rules load, whatever the role", () => {
    expect(guidedVisitFor({ role: "home_overseer", rules: ON, loading: true })).toBeNull();
  });
});

describe("WalkthroughEntryView: GuidedVisit or WalkthroughForm, chosen once", () => {
  const Guided = (p) => <div data-testid="guided">GUIDED[{String(p.facilityId)}|{String(p.isPractice)}]</div>;
  const view = (guided, props = {}, G = Guided) => <WalkthroughEntryView guided={guided} GuidedComponent={G} facilityId={FA} isPractice={false} {...props} />;
  const has = (host, id) => !!host.querySelector(`[data-testid="${id}"]`);

  it("false gives WalkthroughForm, true gives GuidedVisit with the same props", async () => {
    let r = await mount(view(false));
    expect(has(r.host, "walkthrough-form")).toBe(true); expect(has(r.host, "guided")).toBe(false); r.unmount();
    r = await mount(view(true));
    expect(has(r.host, "guided")).toBe(true); expect(has(r.host, "walkthrough-form")).toBe(false);
    expect(r.host.textContent).toContain(`GUIDED[${FA}|false]`); r.unmount();
  });
  it("Practice: GuidedVisit gets isPractice true and no facility", async () => {
    const r = await mount(view(true, { facilityId: null, isPractice: true }));
    expect(r.host.textContent).toContain("GUIDED[null|true]"); r.unmount();
  });
  it("switch true but GuidedVisit missing: falls back to WalkthroughForm, never nothing", async () => {
    const r = await mount(view(true, {}, null));
    expect(has(r.host, "walkthrough-form")).toBe(true); r.unmount();
  });
  it("null (rules loading) shows nothing, then the first real answer decides", async () => {
    const r = await mount(view(null));
    expect(r.host.textContent).toMatch(/Loading/);
    await act(async () => { r.root.render(view(true)); });
    expect(has(r.host, "guided")).toBe(true); r.unmount();
  });
  it("the choice is kept: a later flip of the switch does not swap the open form, either way", async () => {
    let r = await mount(view(true));
    await act(async () => { r.root.render(view(false)); });
    expect(has(r.host, "guided")).toBe(true); expect(has(r.host, "walkthrough-form")).toBe(false); r.unmount();
    r = await mount(view(false));
    await act(async () => { r.root.render(view(true)); });
    expect(has(r.host, "walkthrough-form")).toBe(true); expect(has(r.host, "guided")).toBe(false); r.unmount();
  });
});

describe("the real care-home page passes the switch to the walkthrough entry", () => {
  it("switch false, or the rules call failed (null): the overseer's entry is told guided=false", async () => {
    for (const rules of [OFF, null]) {
      state.rules = rules; state.entries = [];
      const r = await page(`?facility_id=${FA}`);
      await click(r.host, "Walkthrough");
      expect(r.host.querySelector('[data-testid="entry"]'), String(rules)).toBeTruthy();
      expect(lastGuided()).toBe(false);
      r.unmount();
    }
  });
  it("switch true: the overseer's entry is told guided=true, on the Walkthrough tab and from Today's start button", async () => {
    state.rules = ON;
    let r = await page(`?facility_id=${FA}`);
    await click(r.host, "Walkthrough");
    expect(lastGuided()).toBe(true);
    expect(r.host.textContent).toContain(`ENTRY[guided=true|${FA}|false]`);
    r.unmount();
  });
  it("switch true on Practice: guided=true with isPractice and no facility", async () => {
    state.rules = ON;
    const r = await page("?practice=1");
    await click(r.host, "Walkthrough");
    expect(r.host.textContent).toContain("ENTRY[guided=true|null|true]");
    r.unmount();
  });
  it("rules still loading: the entry is told null (it waits), not false", async () => {
    state.rules = null; state.loading = true;
    const r = await page(`?facility_id=${FA}`);
    await click(r.host, "Walkthrough");
    expect(lastGuided()).toBeNull();
    r.unmount();
  });
  it("another home's route mounts neither form: 'not assigned', no entry at all", async () => {
    state.rules = ON;
    for (const q of [`?facility_id=${FB}`, `?id=${CH_B}`, `?facility_id=${FA}&id=${CH_B}`]) {
      state.entries = [];
      const r = await page(q);
      expect(r.host.textContent, q).toContain("not assigned");
      expect(state.entries, q).toEqual([]);
      expect(r.host.querySelector('[data-testid="walkthrough-form"]'), q).toBeNull();
      r.unmount();
    }
  });
  it("leadership keeps WalkthroughForm: its entry is told guided=false even with the switch on", async () => {
    state.role = "executive_director"; state.access = LEAD; state.rules = ON;
    const r = await page(`?facility_id=${FA}`);
    await click(r.host, "Walkthrough");
    expect(r.host.querySelector('[data-testid="entry"]')).toBeTruthy();
    expect(lastGuided()).toBe(false);
    r.unmount();
  });
});
