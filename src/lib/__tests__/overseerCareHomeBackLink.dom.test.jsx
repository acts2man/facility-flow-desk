// @vitest-environment jsdom
// The care-home page's two "Back to Facilities" buttons sent the Administrator Overseer to /facilities, a path that is not
// on her route list (canAccess says no), so she landed on Access Denied. For home_overseer both buttons now go to
// /care-home and say "Back to My Homes". Every other role keeps "Back to Facilities" -> /facilities.
// This renders the REAL CareHomeDetail (child tabs stubbed), clicks each button and reads where the router went.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const FA = "11111111-1111-4111-8111-111111111111"; // her home, with a care-home record
const FC = "33333333-3333-4333-8333-333333333333"; // on her list, but no facility row and no care-home record -> "Care home not found."
const CH_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const state = vi.hoisted(() => ({ role: "home_overseer", access: null }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: state.role, actualFunctionalRole: state.role, user: { email: "o@x.test" }, actualUser: { role: "user" } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: state.access }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/components/ui/SignedImage", () => ({ default: () => null }));
vi.mock("@/components/carehome/operations/FacilityLicensingChips", () => ({ default: () => null }));
vi.mock("@/components/overseer/OverseerHomeTabs", () => ({ default: () => null }));
vi.mock("@/components/overseer/RepairQueue", () => ({ default: () => null }));
vi.mock("@/components/overseer/MaintenanceGroupSettings", () => ({ default: () => null }));
vi.mock("@/components/carehome/OverviewTab", () => ({ default: () => <div data-testid="overview" /> }));
for (const p of ["ResidentsTab", "StaffTab", "ScheduleTab", "DailyOpsTab", "IncidentsTab", "PhotosTab", "TimeCardsTab", "ChecklistTab", "AppointmentsTab", "WeeklyWalkthroughTab",
  "FacilityLicensingTab", "TrainingTab", "MealsTab", "StaffAssociationTab", "BlankFormsTab", "FacilityInformationTab", "ToDoTab", "MaintenanceTab", "ReportsTab", "CareHomeDocumentsTab", "operations/OperationsTab"]) {
  vi.doMock("@/components/carehome/" + p, () => ({ default: () => null }));
}
vi.mock("@/api/base44Client", () => {
  const ent = new Proxy({}, { get: (_t, name) => ({
    filter: async (q = {}) => {
      if (name === "CareHome") {
        if (q.id === CH_A || q.facility_id === FA) return [{ id: CH_A, name: "Her Home", address: "1 Her St", facility_id: FA }];
        return [];
      }
      if (name === "Facility" && q.id === FA) return [{ id: FA, name: "Her Facility" }];
      return [];
    },
    list: async () => [], create: async () => ({}), update: async () => ({}),
  }) });
  return { base44: { entities: ent, auth: { me: async () => ({}) } }, default: { entities: ent } };
});

import CareHomeDetail from "@/pages/CareHomeDetail";
import { careHomeBackLink } from "@/lib/overseerAccess";
import { canAccess } from "@/lib/permissions";

function Where() { const l = useLocation(); return <div data-testid="where">{l.pathname}</div>; }

/** Render the page at /care-home<search>, click the back button, return its label and where the router went. */
async function clickBack(search) {
  window.history.pushState({}, "", "/care-home" + search); // the page reads its parameters from window.location
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/care-home" + search]}>
          <Where />
          <Routes>
            <Route path="/care-home" element={<CareHomeDetail />} />
            <Route path="*" element={null} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  const btn = [...host.querySelectorAll("button")].find((b) => /^Back to /.test(b.textContent.trim()));
  const label = btn?.textContent.trim() || null;
  const notFound = host.textContent.includes("Care home not found.");
  if (btn) await act(async () => { btn.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  const went = host.querySelector('[data-testid="where"]').textContent;
  act(() => root.unmount()); host.remove();
  return { label, went, notFound };
}

const ACCESS = {
  ok: true, is_overseer: true, portal_open: true, resident_pages_open: false,
  homes: [{ facility_id: FA, home_number: "5", name: "Her Home" }, { facility_id: FC, home_number: "7", name: "Empty Home" }],
};
beforeEach(() => { state.role = "home_overseer"; state.access = ACCESS; });

describe("care-home back buttons for the Administrator Overseer", () => {
  it("top of a home's page: says Back to My Homes and goes to /care-home", async () => {
    const r = await clickBack(`?facility_id=${FA}`);
    expect(r.notFound).toBe(false);
    expect(r.label).toBe("Back to My Homes");
    expect(r.went).toBe("/care-home");
  });
  it("'Care home not found' screen: says Back to My Homes and goes to /care-home", async () => {
    const r = await clickBack(`?facility_id=${FC}`);
    expect(r.notFound).toBe(true);
    expect(r.label).toBe("Back to My Homes");
    expect(r.went).toBe("/care-home");
  });
  it("the target is a path she may open, and the old one is not", () => {
    expect(canAccess("home_overseer", "user", "/care-home", [], [])).toBe(true);
    expect(canAccess("home_overseer", "user", "/facilities", [], [])).toBe(false);
  });
});

describe("every other role is unchanged", () => {
  for (const role of ["executive_director", "home_director", "app_manager", "office_manager"]) {
    it(`${role}: both buttons still say Back to Facilities and go to /facilities`, async () => {
      state.role = role; state.access = { ok: true, homes: [] };
      const top = await clickBack(`?facility_id=${FA}`);
      expect(top).toMatchObject({ notFound: false, label: "Back to Facilities", went: "/facilities" });
      const nf = await clickBack(`?facility_id=${FC}`);
      expect(nf).toMatchObject({ notFound: true, label: "Back to Facilities", went: "/facilities" });
    });
  }
  it("careHomeBackLink: only home_overseer changes", () => {
    expect(careHomeBackLink("home_overseer")).toEqual({ to: "/care-home", label: "Back to My Homes" });
    for (const role of ["executive_director", "home_director", "caregiver", null, undefined, ""]) {
      expect(careHomeBackLink(role)).toEqual({ to: "/facilities", label: "Back to Facilities" });
    }
  });
});
