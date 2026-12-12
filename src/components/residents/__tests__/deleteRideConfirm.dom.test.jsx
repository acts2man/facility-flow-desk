// @vitest-environment jsdom
// The "Delete this ride?" confirm on the Transportation tab. Mounts the REAL TransportationTab with the REAL react-query and the REAL
// confirm dialog, and counts calls to ResidentTransportation.delete. The point: a tap on the trash icon, a double tap, Keep ride,
// Escape and tapping outside all delete NOTHING; only "Delete ride" does, once.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const RIDE = {
  id: "ride-1", resident_id: "res-1", appointment_date: "2026-12-24", appointment_time: "10:00",
  status: "scheduled", transport_type: "private", destination: "Dr. Example",
};
const deleteSpy = vi.fn(async () => ({}));
let rides = [RIDE];

vi.mock("@/api/base44Client", () => {
  const entity = (name) => name === "ResidentTransportation"
    ? { filter: async () => rides, list: async () => rides, delete: (id) => deleteSpy(id) }
    : { filter: async () => [], list: async () => [] };
  return { base44: { entities: new Proxy({}, { get: (_t, name) => entity(name) }), auth: { me: async () => ({}) } } };
});
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "user" }, actualUser: { id: "u1", role: "user" }, functionalRole: "executive_director", actualFunctionalRole: "executive_director" }) }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { from: () => ({ select: () => ({ eq: async () => ({ data: [], error: null }) }) }), rpc: async () => ({ data: [], error: null }) } }));
vi.mock("@/lib/supabaseStorageClient", () => ({ uploadFileToSupabase: async () => ({}) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast() {} }) }));
vi.mock("@/components/residents/PCPSection", () => ({ default: () => null, PCPEditForm: () => null }));
vi.mock("@/components/residents/DentistSection", () => ({ default: () => null }));
vi.mock("@/components/residents/TransportPayerDialog", () => ({ default: () => null }));
vi.mock("@/components/residents/TransportDriverRatesDialog", () => ({ default: () => null }));
vi.mock("@/components/residents/RideDestinationFields", () => ({ default: () => null }));
vi.mock("@/components/residents/TransportRideDriverFields", () => ({ default: () => null }));
vi.mock("@/components/alerts/PCPBypassReviewedBanner", () => ({ default: () => null }));

import TransportationTab from "@/components/residents/TransportationTab";

const resident = { id: "res-1", first_name: "Rosa", last_name: "Lee" };

let root, host, qc;
async function mount() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<QueryClientProvider client={qc}><TransportationTab residentId="res-1" resident={resident} /></QueryClientProvider>);
  });
  await waitFor(() => !!trash());
}
async function waitFor(cond, tries = 40) {
  for (let i = 0; i < tries; i++) {
    if (cond()) return;
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
  throw new Error("waitFor timed out");
}
const click = async (el) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); };
const trash = () => document.querySelector('button[aria-label="Delete this ride"]');
const dialog = () => document.querySelector('[role="alertdialog"]');
const buttonNamed = (name) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === name);

beforeEach(() => { deleteSpy.mockClear(); rides = [RIDE]; });
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("Delete this ride? confirm", () => {
  it("one tap on the trash icon opens the confirm and deletes NOTHING", async () => {
    await mount();
    expect(dialog()).toBeNull();
    await click(trash());
    expect(dialog()).not.toBeNull();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("names the resident, the date and the time", async () => {
    await mount();
    await click(trash());
    const text = dialog().textContent;
    expect(text).toContain("Delete this ride?");
    expect(text).toContain("Rosa Lee");
    expect(text).toContain("Thu, Dec 24, 2026");
    expect(text).toContain("10:00 AM");
    // No claim about the log: the migration deploys separately and may land after the screen.
    expect(text).not.toContain("record");
    expect(text).not.toContain("PNI");
  });

  it("a double tap on the trash icon still deletes nothing", async () => {
    await mount();
    await click(trash());
    await click(trash());
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("Keep ride closes it and deletes nothing", async () => {
    await mount();
    await click(trash());
    await click(buttonNamed("Keep ride"));
    expect(dialog()).toBeNull();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("Escape closes it and deletes nothing", async () => {
    await mount();
    await click(trash());
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await waitFor(() => dialog() === null);
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("focus starts on Keep ride, so Enter cannot delete", async () => {
    await mount();
    await click(trash());
    await waitFor(() => document.activeElement?.textContent?.trim() === "Keep ride");
    expect(document.activeElement.textContent.trim()).toBe("Keep ride");
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("Delete ride deletes exactly that ride, once, and closes the confirm", async () => {
    await mount();
    await click(trash());
    await click(buttonNamed("Delete ride"));
    await waitFor(() => deleteSpy.mock.calls.length > 0);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledWith("ride-1");
    expect(dialog()).toBeNull();
  });

  it("a PNI-charged ride says the charge goes too, in the dialog, without window.confirm", async () => {
    rides = [{ ...RIDE, pni_transaction_id: "pni-1" }];
    const confirmSpy = vi.spyOn(window, "confirm").mockImplementation(() => true);
    await mount();
    await click(trash());
    expect(dialog().textContent).toContain("charged to the resident's PNI account");
    expect(deleteSpy).not.toHaveBeenCalled();
    await click(buttonNamed("Delete ride"));
    await waitFor(() => deleteSpy.mock.calls.length > 0);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
  });
});
