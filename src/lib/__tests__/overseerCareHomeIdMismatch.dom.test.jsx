// @vitest-environment jsdom
// Reviewer finding on #1361: the care-home page honours BOTH ?facility_id= and ?id=. The overseer access check used ?facility_id (hers),
// but the page content came from the care home loaded by ?id= (someone else's). /care-home?facility_id=<hers>&id=<other home's care_home id>
// therefore passed the check and rendered another home. The check must use the RESOLVED record's facility_id and require it to equal the
// requested one. These tests render the real page (child tabs stubbed) with the real access rule.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const FA = "11111111-1111-4111-8111-111111111111"; // her home (facility)
const FB = "22222222-2222-4222-8222-222222222222"; // another home (facility)
const CH_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // her care_home id
const CH_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // the other home's care_home id
const CH_NONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"; // a care_home row with no facility

const state = vi.hoisted(() => ({ role: "home_overseer", access: null, calls: [] }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: state.role, actualFunctionalRole: state.role, user: { email: "o@x.test" }, actualUser: { role: "user" } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: state.access }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/components/ui/SignedImage", () => ({ default: () => null }));
vi.mock("@/components/carehome/operations/FacilityLicensingChips", () => ({ default: () => null }));
vi.mock("@/components/overseer/OverseerHomeTabs", () => ({ default: () => <div data-testid="overseer-tabs" /> }));
vi.mock("@/components/overseer/RepairQueue", () => ({ default: () => null }));
vi.mock("@/components/overseer/MaintenanceGroupSettings", () => ({ default: () => null }));
vi.mock("@/components/carehome/OverviewTab", () => ({ default: ({ careHome }) => <div data-testid="overview">OVERVIEW[{careHome?.name}|{careHome?.facility_id}]</div> }));
for (const p of ["ResidentsTab", "StaffTab", "ScheduleTab", "DailyOpsTab", "IncidentsTab", "PhotosTab", "TimeCardsTab", "ChecklistTab", "AppointmentsTab", "WeeklyWalkthroughTab",
  "FacilityLicensingTab", "TrainingTab", "MealsTab", "StaffAssociationTab", "BlankFormsTab", "FacilityInformationTab", "ToDoTab", "MaintenanceTab", "ReportsTab", "CareHomeDocumentsTab", "operations/OperationsTab"]) {
  vi.doMock("@/components/carehome/" + p, () => ({ default: () => null }));
}
const CARE_HOMES = {
  [CH_A]: { id: CH_A, name: "Her Home", address: "1 Her St", facility_id: FA },
  [CH_B]: { id: CH_B, name: "Someone Elses Home", address: "9 Other Rd", facility_id: FB },
  [CH_NONE]: { id: CH_NONE, name: "Orphan Home", address: "-", facility_id: null },
};
vi.mock("@/api/base44Client", () => {
  const ent = new Proxy({}, { get: (_t, name) => ({
    filter: async (q = {}) => {
      state.calls.push([String(name), JSON.stringify(q)]);
      if (name === "CareHome") {
        if (q.id) return CARE_HOMES[q.id] ? [CARE_HOMES[q.id]] : [];
        if (q.facility_id) return Object.values(CARE_HOMES).filter((c) => c.facility_id === q.facility_id);
      }
      if (name === "Facility" && q.id) return [{ id: q.id, name: q.id === FA ? "Her Facility" : "Other Facility" }];
      return [];
    },
    list: async () => [], create: async () => ({}), update: async () => ({}),
  }) });
  return { base44: { entities: ent, auth: { me: async () => ({}) } }, default: { entities: ent } };
});

import CareHomeDetail from "@/pages/CareHomeDetail";
import { decideCareHomeAccess } from "@/lib/overseerAccess";

async function render(search) {
  window.history.pushState({}, "", "/care-home" + search);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><MemoryRouter><CareHomeDetail /></MemoryRouter></QueryClientProvider>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  const text = host.textContent;
  act(() => root.unmount()); host.remove();
  return text;
}
const ACCESS = { ok: true, is_overseer: true, portal_open: true, resident_pages_open: false, homes: [{ facility_id: FA, home_number: "5", name: "Her Home" }] };
beforeEach(() => { state.role = "home_overseer"; state.access = ACCESS; state.calls = []; });

describe("care-home page, Administrator Overseer: the home that renders is the home that was checked", () => {
  it("REPRODUCTION: ?facility_id=<hers>&id=<other home's care_home id> must NOT render the other home", async () => {
    const text = await render(`?facility_id=${FA}&id=${CH_B}`);
    expect(text).not.toContain("Someone Elses Home");
    expect(text).not.toContain("9 Other Rd");
    expect(text).not.toContain("OVERVIEW[");
    expect(text).toContain("not assigned"); // NOT_ASSIGNED_TEXT
  });
  it("?id=<other home's care_home id> alone is refused", async () => {
    const text = await render(`?id=${CH_B}`);
    expect(text).not.toContain("Someone Elses Home");
  });
  it("a care home with no facility is refused for her", async () => {
    const text = await render(`?id=${CH_NONE}`);
    expect(text).not.toContain("Orphan Home");
  });
  it("her own home still renders by ?facility_id=, by ?id=, and by both when they agree", async () => {
    for (const q of [`?facility_id=${FA}`, `?id=${CH_A}`, `?facility_id=${FA}&id=${CH_A}`]) {
      const text = await render(q);
      expect(text, q).toContain("OVERVIEW[Her Home|" + FA + "]");
    }
  });
});

describe("a blocked overseer causes no fetch of the other home's rooms, residents, staff or assignments", () => {
  it("mismatch URL: nothing is asked for the other home except the care-home lookup that resolves it", async () => {
    await render(`?facility_id=${FA}&id=${CH_B}`);
    const aboutOther = state.calls.filter(([, q]) => q.includes(FB) || q.includes(CH_B));
    expect(aboutOther.map((c) => c[0])).toEqual(["CareHome"]);   // the one lookup that resolves ?id=
    const touched = new Set(state.calls.map((c) => c[0]));
    for (const forbidden of ["Bed", "FunctionalAssignment"]) expect(touched.has(forbidden), forbidden).toBe(false);
  });
});

describe("decideCareHomeAccess: the checked home is the shown home", () => {
  const hers = { homes: [{ facility_id: FA }], portal_open: true };
  const d = (o) => decideCareHomeAccess({ role: "home_overseer", access: hers, ...o });
  it("mismatch, other record, null-facility record and unresolved record", () => {
    expect(d({ requestedFacilityId: FA, resolvedFacilityId: FB })).toMatchObject({ allowed: false, reason: "not_assigned" });
    expect(d({ requestedFacilityId: null, resolvedFacilityId: FB })).toMatchObject({ allowed: false, reason: "not_assigned" });
    expect(d({ requestedFacilityId: FA, resolvedFacilityId: null })).toMatchObject({ allowed: false, reason: "no_home" });
    expect(d({ requestedFacilityId: FA })).toMatchObject({ allowed: true });            // no record yet: decided on the request, as before
    expect(d({ requestedFacilityId: FA, resolvedFacilityId: FA })).toMatchObject({ allowed: true });
    expect(d({ requestedFacilityId: null, resolvedFacilityId: FA })).toMatchObject({ allowed: true });
    expect(d({ requestedFacilityId: FB, resolvedFacilityId: FB })).toMatchObject({ allowed: false, reason: "not_assigned" });
  });
  it("other roles are never restricted, whatever the parameters", () => {
    expect(decideCareHomeAccess({ role: "executive_director", access: null, requestedFacilityId: FA, resolvedFacilityId: FB })).toMatchObject({ restricted: false, allowed: true });
  });
});

describe("everyone else is unchanged", () => {
  it("an executive director still opens a home by either parameter, even when they disagree (no restriction applies)", async () => {
    state.role = "executive_director"; state.access = { ok: true, is_leadership: true, homes: [] };
    const text = await render(`?facility_id=${FA}&id=${CH_B}`);
    expect(text).toContain("Someone Elses Home");
  });
});
