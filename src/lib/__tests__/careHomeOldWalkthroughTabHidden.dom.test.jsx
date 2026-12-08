// @vitest-environment jsdom
// The old "Weekly Walkthrough" care-home tab (id "walkthrough") is hidden for every role; the new "Walkthrough" tab
// (id "overseer-walkthrough") is unchanged. The page is the REAL CareHomeDetail with the real tab rules; only the data calls,
// the access answer and the tab bodies are stubbed (same harness as overseerMarCheckMount.dom.test.jsx).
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

const OVERSEER = { ok: true, is_overseer: true, portal_open: true, practice_access: true, resident_pages_open: false, homes: [{ facility_id: FA, home_number: "5", name: "Her Home" }] };
// What overseer_access() answers for executive_director / app_manager / home_director / compliance_manager (overseer__is_leadership()).
const LEADERSHIP = { ok: true, is_overseer: false, is_leadership: true, is_maintenance_member: false, portal_open: true, homes: [] };

async function tabLabels(role, access, rules = null) {
  state.role = role; state.access = access; state.rules = rules;
  window.history.pushState({}, "", `/care-home?facility_id=${FA}`);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><MemoryRouter><CareHomeDetail /></MemoryRouter></QueryClientProvider>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  const labels = [...host.querySelectorAll("button")].map((b) => b.textContent.trim());
  act(() => root.unmount()); host.remove();
  return labels;
}

beforeEach(() => { state.role = "home_overseer"; state.access = OVERSEER; state.rules = null; });

describe("care-home tab list: new Walkthrough shown, old Weekly Walkthrough hidden", () => {
  const cases = [
    ["overseer", "home_overseer", OVERSEER],
    ["team lead", "compliance_manager", LEADERSHIP],
    ["home director", "home_director", LEADERSHIP],
    ["admin (app_manager)", "app_manager", LEADERSHIP],
    ["admin (executive_director)", "executive_director", LEADERSHIP],
  ];
  it.each(cases)("%s", async (_name, role, access) => {
    const labels = await tabLabels(role, access);
    expect(labels).toContain("Walkthrough");
    expect(labels).not.toContain("Weekly Walkthrough");
  });

  it("a role that never had the new tab (home_admin) still gets no Weekly Walkthrough", async () => {
    const labels = await tabLabels("home_admin", { ok: true });
    expect(labels).not.toContain("Weekly Walkthrough");
    expect(labels).not.toContain("Walkthrough");
  });

  it("leadership keeps every other tab it had (only the one tab is gone)", async () => {
    const labels = await tabLabels("home_director", LEADERSHIP);
    for (const l of ["Overview", "Today", "Residents", "Staff", "Schedule", "Daily Operations", "Incidents", "Appointments", "Facility Licensing", "Training", "Checklist", "Reports", "Documents", "Settings"]) {
      expect(labels, l).toContain(l);
    }
  });
});

const REPORT_ON = { "page_open.report": "true" };
const REPORT_OFF = { "page_open.report": "false" };
const ALL_ON = { "page_open.report": "true", "page_open.mar_check": "true", "page_open.scorecard": "true" };

describe("the other scorecard tabs from main are unaffected", () => {
  const leaders = [["team lead", "compliance_manager"], ["home director", "home_director"], ["admin (app_manager)", "app_manager"], ["admin (executive_director)", "executive_director"]];

  it.each(leaders)("%s, page_open.report 'true': Scorecards and Walkthrough show, Weekly Walkthrough does not", async (_n, role) => {
    const labels = await tabLabels(role, LEADERSHIP, REPORT_ON);
    expect(labels).toContain("Scorecards");
    expect(labels).toContain("Walkthrough");
    expect(labels).not.toContain("Weekly Walkthrough");
    // The overseer's own tabs never reach leadership.
    expect(labels).not.toContain("MAR Check");
    expect(labels).not.toContain("Scorecard");
  });

  it.each(leaders)("%s, page_open.report 'false' or no answer: no Scorecards tab", async (_n, role) => {
    for (const rules of [REPORT_OFF, null]) {
      expect(await tabLabels(role, LEADERSHIP, rules)).not.toContain("Scorecards");
    }
  });

  it("the overseer never sees Scorecards, even with every switch on; her own MAR Check and Scorecard stay, Weekly Walkthrough stays gone", async () => {
    const labels = await tabLabels("home_overseer", OVERSEER, ALL_ON);
    expect(labels).not.toContain("Scorecards");
    expect(labels).toContain("MAR Check");
    expect(labels).toContain("Scorecard");
    expect(labels).toContain("Walkthrough");
    expect(labels).not.toContain("Weekly Walkthrough");
  });

  it("the overseer's tab list with only her own switches off is unchanged: no MAR Check, no Scorecard, no Scorecards", async () => {
    const labels = await tabLabels("home_overseer", OVERSEER, { "page_open.report": "true" });
    for (const l of ["MAR Check", "Scorecard", "Scorecards", "Weekly Walkthrough"]) expect(labels, l).not.toContain(l);
  });
});

describe("the old tab is hidden, not deleted", () => {
  const root = path.resolve(__dirname, "../..");
  it("the component file is still in the repo and the care-home page no longer lists or mounts it", () => {
    expect(fs.existsSync(path.join(root, "components/carehome/WeeklyWalkthroughTab.jsx"))).toBe(true);
    const page = fs.readFileSync(path.join(root, "pages/CareHomeDetail.jsx"), "utf8");
    expect(page).not.toMatch(/id:\s*"walkthrough"/);
    expect(page).not.toMatch(/<WeeklyWalkthroughTab/);
  });
});
