// @vitest-environment jsdom
// My Reports on the care-home page: the Reports tab shows My Reports only for the overseer while page_open.my_reports is 'true'.
// Every other case (switch off, no answer, any other role) keeps the old Reports tab. Same harness as careHomeOldWalkthroughTabHidden.dom.test.jsx:
// the REAL CareHomeDetail and the real tab rules; only data calls, the access answer and the tab bodies are stubbed.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const FA = "11111111-1111-4111-8111-111111111111";
const CH_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const state = vi.hoisted(() => ({ role: "home_overseer", access: null, rules: null }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: state.role, actualFunctionalRole: state.role, user: { email: "o@x.test" }, actualUser: { role: "user" } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: state.access }) }));
// Like the real hook: the page switches are answered only when the page asks for them (enabled).
vi.mock("@/hooks/useOverseerRules", () => ({ useOverseerRules: (o) => ({ loading: false, rules: o?.enabled ? state.rules : null }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/components/ui/SignedImage", () => ({ default: () => null }));
vi.mock("@/components/carehome/operations/FacilityLicensingChips", () => ({ default: () => null }));
vi.mock("@/components/overseer/OverseerHomeTabs", () => ({ default: () => <div data-testid="overseer-tabs" /> }));
vi.mock("@/components/overseer/RepairQueue", () => ({ default: () => null }));
vi.mock("@/components/overseer/MaintenanceGroupSettings", () => ({ default: () => null }));
vi.mock("@/components/overseer/MarCheckMount", () => ({ default: () => null }));
vi.mock("@/components/overseer/ScorecardMount", () => ({ default: () => null }));
vi.mock("@/components/overseer/LeadershipScorecardMount", () => ({ default: () => <div data-testid="leadership-scorecards" /> }));
vi.mock("@/components/overseer/MyReportsMount", () => ({ default: (p) => <div data-testid="my-reports-mount" data-facility={p.facilityId} /> }));
vi.mock("@/components/carehome/ReportsTab", () => ({ default: () => <div data-testid="old-reports-tab" /> }));
vi.mock("@/components/carehome/OverviewTab", () => ({ default: () => <div data-testid="overview" /> }));
for (const p of ["ResidentsTab", "StaffTab", "ScheduleTab", "DailyOpsTab", "IncidentsTab", "PhotosTab", "TimeCardsTab", "ChecklistTab", "AppointmentsTab", "WeeklyWalkthroughTab",
  "FacilityLicensingTab", "TrainingTab", "MealsTab", "StaffAssociationTab", "BlankFormsTab", "FacilityInformationTab", "ToDoTab", "MaintenanceTab", "CareHomeDocumentsTab", "operations/OperationsTab"]) {
  vi.doMock("@/components/carehome/" + p, () => ({ default: () => null }));
}
vi.mock("@/api/base44Client", () => {
  const ent = new Proxy({}, { get: (_t, name) => ({
    filter: async (q = {}) => {
      if (name === "CareHome") return [{ id: CH_A, name: "Her Home", address: "1 Her St", facility_id: FA }];
      if (name === "Facility" && q.id) return [{ id: q.id, name: "Facility" }];
      return [];
    },
    list: async () => [], create: async () => ({}), update: async () => ({}),
  }) });
  return { base44: { entities: ent, auth: { me: async () => ({}) } }, default: { entities: ent } };
});


import CareHomeDetail from "@/pages/CareHomeDetail";

const OVERSEER = { ok: true, is_overseer: true, portal_open: true, practice_access: true, resident_pages_open: false, homes: [{ facility_id: FA, home_number: "12", name: "Her Home" }] };
const LEADERSHIP = { ok: true, is_overseer: false, is_leadership: true, is_maintenance_member: false, portal_open: true, homes: [] };

async function openReports(role, access, rules) {
  state.role = role; state.access = access; state.rules = rules;
  window.history.pushState({}, "", `/care-home?facility_id=${FA}`);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><MemoryRouter><CareHomeDetail /></MemoryRouter></QueryClientProvider>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  const tab = [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Reports");
  if (tab) { await act(async () => { tab.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); }
  const res = {
    hasTab: !!tab,
    mine: host.querySelector('[data-testid="my-reports-mount"]'),
    old: !!host.querySelector('[data-testid="old-reports-tab"]'),
  };
  res.mineFacility = res.mine ? res.mine.getAttribute("data-facility") : null;
  res.mine = !!res.mine;
  act(() => root.unmount()); host.remove();
  return res;
}

beforeEach(() => { state.role = "home_overseer"; state.access = OVERSEER; state.rules = null; });

describe("care-home Reports tab", () => {
  it("overseer, page_open.my_reports 'true': My Reports replaces the old placeholder, for the home the page shows", async () => {
    const r = await openReports("home_overseer", OVERSEER, { "page_open.my_reports": "true" });
    expect(r.hasTab).toBe(true);
    expect(r.mine).toBe(true);
    expect(r.old).toBe(false);
    expect(r.mineFacility).toBe(FA);
  });

  it("overseer, switch 'false' (the shipped value), no answer, or an odd value: the old Reports tab, unchanged", async () => {
    for (const rules of [{ "page_open.my_reports": "false" }, {}, null, { "page_open.my_reports": "maybe" }]) {
      const r = await openReports("home_overseer", OVERSEER, rules);
      expect(r.hasTab).toBe(true);
      expect(r.old, JSON.stringify(rules)).toBe(true);
      expect(r.mine, JSON.stringify(rules)).toBe(false);
    }
  });

  it("the old Reports tab is what every other role sees, even with the switch 'true'", async () => {
    const on = { "page_open.my_reports": "true", "page_open.report": "true" };
    for (const [role, access] of [["executive_director", LEADERSHIP], ["app_manager", LEADERSHIP], ["home_director", LEADERSHIP], ["compliance_manager", LEADERSHIP], ["home_admin", { ok: true }]]) {
      const r = await openReports(role, access, on);
      expect(r.old, role).toBe(true);
      expect(r.mine, role).toBe(false);
    }
  });
});
