// @vitest-environment jsdom
//
// Deleting a ride asks first. Owner rule (Troy, 2026-12-11): an Administrator Overseer may delete rides at
// her own homes, but there must be an "Are you sure you want to delete this ride?" prompt before anything
// goes - and the prompt is for EVERY role that can delete, not only hers.
//
// Before this change the trash icon deleted on the first tap. The one exception was a ride already charged
// to the resident's PNI account, which showed a browser window.confirm; every other ride went with no
// question at all. This test mounts the REAL TransportationTab over a REAL ride store and clicks the REAL
// trash icon, so it fails if the prompt is ever removed or if Cancel is ever wired to a delete.
//
// What it proves: Cancel leaves the ride in place and calls no delete; Delete removes EXACTLY one ride (the
// one that was tapped) and leaves the other alone. It is run for every role in the repo's role list that the
// `manage_transportation` permission lets delete, so a new deleting role cannot skip the prompt.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import fs from "node:fs";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// ── a ride store the real component reads and the real delete mutation writes ──────────────────────────
const RIDE_A = { id: "ride-a", resident_id: "res-1", appointment_date: "2027-03-04", status: "scheduled", transportation_type: "private" };
const RIDE_B = { id: "ride-b", resident_id: "res-1", appointment_date: "2027-03-11", status: "scheduled", transportation_type: "private" };

let rides = [];
const deleteCalls = [];
let currentRole = "executive_director";

vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: new Proxy({}, {
      get: (_t, name) => ({
        // the real call is .filter({ resident_id }, "-appointment_date"), so the newest ride is listed first
        filter: async () => (name === "ResidentTransportation"
          ? [...rides].sort((a, b) => String(b.appointment_date).localeCompare(String(a.appointment_date)))
          : []),
        list: async () => [],
        delete: async (id) => { deleteCalls.push(id); rides = rides.filter((r) => r.id !== id); },
      }),
    }),
    auth: { me: async () => ({}) },
  },
}));

// A small stand-in for react-query: useQuery serves the store, useMutation really runs mutationFn then onSuccess.
vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }) => ({
    // the real queryFn is .filter({ resident_id }, "-appointment_date"), so the newest ride is listed first
    data: queryKey[0] === "transportation-appointments"
      ? [...rides].sort((a, b) => String(b.appointment_date).localeCompare(String(a.appointment_date)))
      : [],
    isLoading: false,
  }),
  useMutation: ({ mutationFn, onSuccess, onError }) => ({
    isPending: false,
    mutate: (vars) => { Promise.resolve(mutationFn(vars)).then((r) => onSuccess?.(r), (e) => onError?.(e)); },
    mutateAsync: async (vars) => mutationFn(vars),
  }),
  useQueryClient: () => ({ invalidateQueries() {} }),
}));

vi.mock("@/lib/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "u1", role: "user" }, actualUser: { id: "u1", role: "user" },
    functionalRole: currentRole, actualFunctionalRole: currentRole,
  }),
}));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { from: () => ({ select: () => ({ eq: async () => ({ data: [], error: null }) }) }), rpc: async () => ({ data: [], error: null }) } }));
vi.mock("@/lib/supabaseStorageClient", () => ({ uploadFileToSupabase: async () => ({}) }));
const toasts = [];
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: (t) => toasts.push(t) }) }));
vi.mock("@/components/residents/PCPSection", () => ({ default: () => null, PCPEditForm: () => null }));
vi.mock("@/components/residents/DentistSection", () => ({ default: () => null }));
vi.mock("@/components/residents/TransportPayerDialog", () => ({ default: () => null }));
vi.mock("@/components/residents/TransportDriverRatesDialog", () => ({ default: () => null }));
vi.mock("@/components/residents/RideDestinationFields", () => ({ default: () => null }));
vi.mock("@/components/residents/TransportRideDriverFields", () => ({ default: () => null }));
vi.mock("@/components/alerts/PCPBypassReviewedBanner", () => ({ default: () => null }));

import { createRoot } from "react-dom/client";
import TransportationTab from "@/components/residents/TransportationTab";
import { hasPermission, ROLE_NAV_ACCESS } from "@/lib/permissions";
import { rideDeletePrompt, RIDE_DELETE_TITLE } from "@/lib/transportRideDelete";

const resident = { id: "res-1", first_name: "Jane", last_name: "Doe" };

let root, host;
async function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<TransportationTab residentId="res-1" resident={resident} />); });
  await act(async () => {});
}
beforeEach(() => { rides = [{ ...RIDE_A }, { ...RIDE_B }]; deleteCalls.length = 0; toasts.length = 0; currentRole = "executive_director"; });
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); document.body.innerHTML = ""; });

const click = async (el) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await act(async () => {}); };
const trashButtons = () => [...document.querySelectorAll('[data-testid="ride-delete"]')];
const promptOpen = () => !!document.querySelector('[data-testid="ride-delete-confirm"]');
const promptText = () => document.querySelector('[data-testid="ride-delete-confirm"]')?.textContent || "";
const buttonTestId = (id) => document.querySelector(`[data-testid="${id}"]`);

describe("the ride delete prompt", () => {
  it("does not open on its own, and one trash icon per ride opens it without deleting", async () => {
    await mount();
    expect(promptOpen()).toBe(false);
    expect(trashButtons()).toHaveLength(2);

    await click(trashButtons()[0]);
    expect(promptOpen()).toBe(true);
    expect(promptText()).toContain(RIDE_DELETE_TITLE);
    expect(deleteCalls).toEqual([]);
    expect(rides).toHaveLength(2);
  });

  it("names the resident and the ride date in plain words", async () => {
    await mount();
    await click(trashButtons()[0]);
    const text = promptText();
    expect(text).toContain("Jane Doe");
    expect(text).toContain("Mar 11, 2027");          // the tab lists the newest ride first
    expect(text).toContain("It cannot be undone.");
  });

  it("CANCEL leaves the ride in place and calls no delete", async () => {
    await mount();
    await click(trashButtons()[0]);
    await click(buttonTestId("ride-delete-cancel"));

    expect(promptOpen()).toBe(false);
    expect(deleteCalls).toEqual([]);                  // nothing was asked of the database
    expect(rides).toHaveLength(2);                    // both rides are still there
    expect(rides.map((r) => r.id).sort()).toEqual(["ride-a", "ride-b"]);
    expect(trashButtons()).toHaveLength(2);
  });

  it("CONFIRM deletes exactly one ride - the one that was tapped", async () => {
    await mount();
    const before = rides.length;
    await click(trashButtons()[0]);                   // the newest ride, ride-b
    await click(buttonTestId("ride-delete-go"));

    expect(deleteCalls).toEqual(["ride-b"]);          // one call, for that ride only
    expect(rides).toHaveLength(before - 1);           // exactly one fewer
    expect(rides.map((r) => r.id)).toEqual(["ride-a"]);
    expect(promptOpen()).toBe(false);
    expect(toasts.some((t) => t.title === "Appointment removed")).toBe(true);
  });

  it("a second ride can still be deleted afterwards, one prompt each", async () => {
    await mount();
    await click(trashButtons()[0]);
    await click(buttonTestId("ride-delete-go"));
    await click(trashButtons()[0]);
    expect(promptOpen()).toBe(true);
    await click(buttonTestId("ride-delete-go"));
    expect(deleteCalls).toEqual(["ride-b", "ride-a"]);
    expect(rides).toHaveLength(0);
  });

  it("adds the PNI charge sentence only for a ride that carries one", async () => {
    rides = [{ ...RIDE_A, pni_transaction_id: "pni-1" }];
    await mount();
    await click(trashButtons()[0]);
    expect(document.querySelector('[data-testid="ride-delete-pni"]')).toBeTruthy();
    expect(promptText()).toContain("PNI account");

    await click(buttonTestId("ride-delete-cancel"));
    expect(deleteCalls).toEqual([]);
    expect(rides).toHaveLength(1);
  });
});

// Every deleting role, not only the overseer. One component serves the staff tab, the overseer view and the
// limited view, so this covers all three screens.
const DELETING_ROLES = Object.keys(ROLE_NAV_ACCESS).filter((r) => hasPermission(r, "user", "manage_transportation"));

describe("every role that can delete is asked first", () => {
  it("the role list is not empty (so the loop below is not vacuous)", () => {
    expect(DELETING_ROLES.length).toBeGreaterThan(0);
  });
  for (const role of DELETING_ROLES) {
    it(`${role}: Cancel keeps the ride, Delete removes exactly one`, async () => {
      currentRole = role;
      await mount();
      expect(trashButtons()).toHaveLength(2);

      await click(trashButtons()[0]);
      expect(promptOpen()).toBe(true);
      await click(buttonTestId("ride-delete-cancel"));
      expect(deleteCalls).toEqual([]);
      expect(rides).toHaveLength(2);

      await click(trashButtons()[0]);
      await click(buttonTestId("ride-delete-go"));
      expect(deleteCalls).toHaveLength(1);
      expect(rides).toHaveLength(1);
    });
  }
});

describe("the wording helper", () => {
  it("is one plain sentence naming the resident and the date", () => {
    expect(rideDeletePrompt({ appointment_date: "2027-03-04" }, resident)).toEqual({
      title: "Are you sure you want to delete this ride?",
      body: "This deletes Jane Doe's ride on Mar 4, 2027. It cannot be undone.",
      pniWarning: "",
    });
  });
  it("says a missing date in words rather than printing Invalid Date", () => {
    const p = rideDeletePrompt({ appointment_date: "" }, resident);
    expect(p.body).toBe("This deletes Jane Doe's ride with no date set. It cannot be undone.");
    expect(p.body).not.toContain("Invalid");
  });
  it("falls back to plain words when the resident row has no name", () => {
    expect(rideDeletePrompt({ appointment_date: "2027-03-04" }, {}).body)
      .toBe("This deletes this resident's ride on Mar 4, 2027. It cannot be undone.");
  });
  it("keeps the PNI sentence it replaced", () => {
    expect(rideDeletePrompt({ pni_transaction_id: "x" }, resident).pniWarning)
      .toBe("This ride was charged to the resident's PNI account. Deleting it removes that charge too.");
  });
});

describe("one delete path", () => {
  it("the tab is the only place a ride is deleted, and it never deletes straight from the trash icon", () => {
    const src = fs.readFileSync("src/components/residents/TransportationTab.jsx", "utf8");
    // the trash icon only opens the prompt
    expect(src).toMatch(/data-testid="ride-delete"[\s\S]{0,200}setDeleteTarget\(appt\)/);
    // the browser confirm it replaced is gone
    expect(src).not.toContain("window.confirm");
    // exactly one mutate() of the delete mutation, inside the prompt's action
    expect(src.match(/deleteMutation\.mutate\(/g)).toHaveLength(1);
  });
});
