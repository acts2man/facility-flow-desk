// @vitest-environment jsdom
// Every "Add Appointment" click, in BOTH resident transportation tabs (staff TransportationTab and the overseer's
// OverseerTransportTab), must show the transportation steps first. Continue opens that tab's appointment form; Cancel opens
// nothing. This mounts the REAL tabs in a DOM and clicks the REAL button, so it fails if either tab's button ever opens the
// form directly. A source scan also fails if a new "Add Appointment" button appears anywhere without the shared component.
import { describe, it, expect, vi, afterEach } from "vitest";
import React, { act } from "react";
import fs from "node:fs";
import path from "node:path";
import { createRoot } from "react-dom/client";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }) => ({ data: queryKey[0] === "transportation-profile" ? [] : [], isLoading: false }),
  useMutation: () => ({ mutate() {}, mutateAsync: async () => {}, isPending: false }),
  useQueryClient: () => ({ invalidateQueries() {} }),
}));
vi.mock("@/api/base44Client", () => ({ base44: { entities: new Proxy({}, { get: () => ({ filter: async () => [], list: async () => [] }) }), auth: { me: async () => ({}) } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "user" }, actualUser: { id: "u1", role: "user" }, functionalRole: "executive_director", actualFunctionalRole: "executive_director" }) }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { from: () => ({ select: () => ({ eq: async () => ({ data: [], error: null }) }) }), rpc: async () => ({ data: [], error: null }) } }));
vi.mock("@/lib/supabaseStorageClient", () => ({ uploadFileToSupabase: async () => ({}) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast() {} }) }));
// Sections that fetch on their own are not under test here.
vi.mock("@/components/residents/PCPSection", () => ({ default: () => null, PCPEditForm: () => null }));
vi.mock("@/components/residents/DentistSection", () => ({ default: () => null }));
vi.mock("@/components/residents/TransportPayerDialog", () => ({ default: () => null }));
vi.mock("@/components/residents/TransportDriverRatesDialog", () => ({ default: () => null }));
vi.mock("@/components/residents/RideDestinationFields", () => ({ default: () => null }));
vi.mock("@/components/residents/TransportRideDriverFields", () => ({ default: () => null }));
vi.mock("@/components/alerts/PCPBypassReviewedBanner", () => ({ default: () => null }));

import TransportationTab from "@/components/residents/TransportationTab";
import OverseerTransportTab from "@/components/overseer/resident/OverseerTransportTab";
import AddAppointmentButton, { TRANSPORT_STEPS, TRANSPORT_STEPS_INTRO } from "@/components/transportation/AddAppointmentButton";

const resident = { id: "res-1", first_name: "Test", last_name: "Resident" };
const STEP_TEXT = "Are they capable of taking ModivCare or Regional Transit?";

let root, host;
async function mount(el) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(el); });
}
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); document.body.innerHTML = ""; });

const buttonNamed = (name) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
const click = async (el) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); };
// The appointment FORM is a role=dialog titled "Add Appointment"; the steps pop-up is a role=alertdialog.
const formOpen = () => [...document.querySelectorAll('[role="dialog"]')].some((d) => d.textContent.includes("Add Appointment"));
const stepsOpen = () => !!document.querySelector('[role="alertdialog"]')?.textContent.includes(STEP_TEXT);

describe("the transportation steps text", () => {
  it("is the owner's wording, with ModivCare spelled as written", () => {
    expect(TRANSPORT_STEPS_INTRO).toBe("If we need to schedule transportation, follow these steps:");
    expect(TRANSPORT_STEPS).toEqual([
      "Can a family member take them?",
      "Are they capable of taking ModivCare or Regional Transit?",
      "Can the overseer or caregiver take the resident to the appointment?",
      "Reach out to Team Lead to confirm if acceptable to schedule Lyft/Uber and for further instructions.",
    ]);
  });
});

describe("AddAppointmentButton", () => {
  it("shows the steps first; Cancel does not add, Continue does", async () => {
    const onAdd = vi.fn();
    await mount(<AddAppointmentButton onAdd={onAdd} />);
    await click(buttonNamed("Add Appointment"));
    expect(stepsOpen()).toBe(true);
    for (const s of TRANSPORT_STEPS) expect(document.body.textContent).toContain(s);
    expect(onAdd).not.toHaveBeenCalled();
    await click(buttonNamed("Cancel"));
    expect(stepsOpen()).toBe(false);
    expect(onAdd).not.toHaveBeenCalled();
    await click(buttonNamed("Add Appointment"));
    await click(buttonNamed("Continue"));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(stepsOpen()).toBe(false);
  });
});

for (const [label, el] of [
  ["staff TransportationTab", () => <TransportationTab residentId="res-1" resident={resident} />],
  ["overseer OverseerTransportTab", () => <OverseerTransportTab resident={resident} />],
]) {
  describe(label, () => {
    it("Add Appointment shows the steps before the form; Cancel opens no form; Continue opens it", async () => {
      await mount(el());
      const btn = buttonNamed("Add Appointment");
      expect(btn).toBeTruthy();
      await click(btn);
      expect(stepsOpen()).toBe(true);
      expect(formOpen()).toBe(false);
      await click(buttonNamed("Cancel"));
      expect(formOpen()).toBe(false);
      await click(buttonNamed("Add Appointment"));
      await click(buttonNamed("Continue"));
      expect(formOpen()).toBe(true);
    });
  });
}

describe("one source of truth", () => {
  it("no 'Add Appointment' button label exists outside the shared component", () => {
    const hits = [];
    const walk = (d) => {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, f.name);
        if (f.isDirectory()) { if (f.name !== "__tests__") walk(p); continue; }
        if (!/\.(jsx?|tsx?)$/.test(f.name)) continue;
        if (/>\s*Add Appointment\s*</.test(fs.readFileSync(p, "utf8"))) hits.push(p);
      }
    };
    walk("src");
    expect(hits).toEqual([path.join("src", "components", "transportation", "AddAppointmentButton.jsx")]);
  });
  it("both tabs import the shared component", () => {
    for (const f of ["src/components/residents/TransportationTab.jsx", "src/components/overseer/resident/OverseerTransportTab.jsx"]) {
      expect(fs.readFileSync(f, "utf8")).toContain('import AddAppointmentButton from "@/components/transportation/AddAppointmentButton"');
    }
  });
});
