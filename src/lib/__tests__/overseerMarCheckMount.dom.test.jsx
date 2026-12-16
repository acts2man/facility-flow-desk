// @vitest-environment jsdom
// MAR Check tab on the real care-home page (Slice 2 step 2): the overseer on her own home or Practice, only while page_open.mar_check is
// 'true'. The page, the access rules, the mount and the MAR screen are real; the rules answer and the MAR RPCs are stubbed
// (src/lib/__fixtures__/marcheckStubTransport.js). Also keeps the 1b417af rule: a home that is not hers shows "not assigned" and mounts nothing.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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

const state = vi.hoisted(() => ({ role: "home_overseer", access: null, rules: null, rulesEnabledArg: [] }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: state.role, actualFunctionalRole: state.role, user: { email: "o@x.test" }, actualUser: { role: "user" } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: state.access }) }));
vi.mock("@/hooks/useOverseerRules", () => ({ useOverseerRules: (o) => { state.rulesEnabledArg.push(o?.enabled); return { loading: false, rules: o?.enabled ? state.rules : null }; } }));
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
import { setMarCheckTransport } from "@/lib/overseerMarCheckApi";
import { createMarCheckStub } from "@/lib/__fixtures__/marcheckStubTransport";

const ON = { "page_open.mar_check": "true" };
const OFF = { "page_open.mar_check": "false" };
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
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const click = async (host, label) => { await act(async () => { button(host, label).click(); }); await settle(); };
const has = (host, id) => !!host.querySelector(`[data-testid="${id}"]`);
let stub;

beforeEach(() => {
  state.role = "home_overseer"; state.access = OVERSEER; state.rules = OFF; state.rulesEnabledArg = [];
  stub = createMarCheckStub(); setMarCheckTransport(stub.transport);
});
afterEach(() => setMarCheckTransport(null));
const marCalls = () => stub.state.calls.filter((c) => c.name.startsWith("mar_check"));

describe("(1) switch 'false', or the rules call failing: the portal is as on main", () => {
  const cases = [["home_overseer", OVERSEER], ["executive_director", LEAD], ["caregiver", { ok: true }], ["home_admin", { ok: true }]];
  for (const rules of [OFF, null]) {
    it.each(cases)(`%s, rules ${rules ? "all false" : "failed (null)"}`, async (role, access) => {
      state.role = role; state.access = access; state.rules = rules;
      const { host, unmount } = await mount(`?facility_id=${FA}`);
      expect(button(host, "MAR Check")).toBeUndefined();
      expect(marCalls()).toEqual([]);
      unmount();
    });
  }
  it("the overseer's tab buttons are exactly the same with the switch false as with no rules at all", async () => {
    const labels = (host) => [...host.querySelectorAll("button")].map((b) => b.textContent.trim());
    state.rules = OFF; let r = await mount(`?facility_id=${FA}`); const off = labels(r.host); r.unmount();
    state.rules = null; r = await mount(`?facility_id=${FA}`); const none = labels(r.host); r.unmount();
    expect(off).toEqual(none);
  });
  it("the rules request is made for the overseer only; a caregiver and home admin make none; leadership asks only for its own Scorecards tab", async () => {
    for (const [role, access] of [["caregiver", { ok: true }], ["home_admin", { ok: true }]]) {
      state.role = role; state.access = access; state.rules = ON; state.rulesEnabledArg = [];
      const { host, unmount } = await mount(`?facility_id=${FA}`);
      expect(state.rulesEnabledArg.every((v) => v === false), role).toBe(true);
      expect(button(host, "MAR Check"), role).toBeUndefined();
      unmount();
    }
    state.role = "executive_director"; state.access = LEAD; state.rules = ON; state.rulesEnabledArg = [];
    const lead = await mount(`?facility_id=${FA}`);
    expect(button(lead.host, "MAR Check")).toBeUndefined();
    lead.unmount();
    state.role = "home_overseer"; state.access = OVERSEER; state.rulesEnabledArg = [];
    const r = await mount(`?facility_id=${FA}`);
    expect(state.rulesEnabledArg.some((v) => v === true)).toBe(true);
    r.unmount();
  });
});

describe("(2) page_open.mar_check 'true': the tab mounts and loads the check for her own home only", () => {
  beforeEach(() => { state.rules = ON; });
  it("her home, by ?facility_id= and by ?id=: tab shows, screen loads, mar_check_start is asked for HER facility only", async () => {
    for (const q of [`?facility_id=${FA}`, `?id=${CH_A}`]) {
      stub = createMarCheckStub(); setMarCheckTransport(stub.transport);
      const { host, unmount } = await mount(q);
      expect(button(host, "MAR Check"), q).toBeTruthy();
      expect(marCalls(), q).toEqual([]);                         // nothing is requested until she opens the tab
      await click(host, "MAR Check");
      expect(has(host, "mar-check-page"), q).toBe(true);
      const starts = marCalls().filter((c) => c.name === "mar_check_start");
      expect(starts.length, q).toBeGreaterThan(0);
      for (const c of starts) expect(c.args.p_facility_id, q).toBe(FA);
      unmount();
    }
  });
  it("another home's route: 'not assigned', no tab, no MAR request", async () => {
    for (const q of [`?facility_id=${FB}`, `?id=${CH_B}`, `?facility_id=${FA}&id=${CH_B}`]) {
      const { host, unmount } = await mount(q);
      expect(host.textContent, q).toContain("not assigned");
      expect(button(host, "MAR Check"), q).toBeUndefined();
      expect(marCalls(), q).toEqual([]);
      unmount();
    }
  });
  it("Practice: the tab shows and the screen asks for the Practice check (no facility id)", async () => {
    const { host, unmount } = await mount("?practice=1");
    await click(host, "MAR Check");
    expect(has(host, "mar-check-page")).toBe(true);
    const starts = marCalls().filter((c) => c.name === "mar_check_start");
    expect(starts.length).toBeGreaterThan(0);
    for (const c of starts) expect(c.args.p_facility_id).toBeNull();
    unmount();
  });
  it("Practice without practice_access shows nothing and requests nothing", async () => {
    state.access = { ...OVERSEER, practice_access: false };
    const { host, unmount } = await mount("?practice=1");
    expect(button(host, "MAR Check")).toBeUndefined();
    expect(marCalls()).toEqual([]);
    unmount();
  });
  it("leadership, a caregiver and a home admin see no tab and make no request", async () => {
    for (const [role, access] of [["executive_director", LEAD], ["caregiver", { ok: true }], ["home_admin", { ok: true }]]) {
      state.role = role; state.access = access;
      const { host, unmount } = await mount(`?facility_id=${FA}`);
      expect(button(host, "MAR Check"), role).toBeUndefined();
      expect(marCalls(), role).toEqual([]);
      unmount();
    }
  });
  it("before her portal opens the tab shows the opening sentence, not the screen, and requests nothing", async () => {
    state.access = { ...OVERSEER, portal_open: false, portal_opens_on: "2026-12-14" };
    const { host, unmount } = await mount(`?facility_id=${FA}`);
    await click(host, "MAR Check");
    expect(has(host, "mar-check-page")).toBe(false);
    expect(host.textContent).toContain("2026-12-14");
    expect(marCalls()).toEqual([]);
    unmount();
  });
  it("a window the database refuses (not open yet) is shown as the database's own sentence", async () => {
    stub = createMarCheckStub({ refuse: { start: { code: "window_closed", error: "This week's MAR check opens on Tuesday, Dec 8." } } });
    setMarCheckTransport(stub.transport);
    const { host, unmount } = await mount(`?facility_id=${FA}`);
    await click(host, "MAR Check");
    expect(host.textContent).toContain("opens on Tuesday");
    expect(has(host, "mar-check-page")).toBe(false);
    unmount();
  });
});
