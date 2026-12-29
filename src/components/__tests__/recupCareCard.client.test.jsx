/**
 * @vitest-environment jsdom
 *
 * Anthem Recuperative Care card: mounts with the API mocked, so a runtime error in the screen fails here, and checks
 * that a disabled card makes no request (other payers and other roles see nothing new).
 */
import React, { act } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({
  getTrack: vi.fn(), saveTrack: vi.fn(), saveAuthorization: vi.fn(), recordDuty: vi.fn(), recordDischarge: vi.fn(),
  homesOverview: vi.fn(), saveHome: vi.fn(), addHomeDocument: vi.fn(), addInspection: vi.fn(),
  saveCorrectiveAction: vi.fn(), uploadHomeFile: vi.fn(), openHomeFile: vi.fn(),
}));
vi.mock("@/lib/recupTrackApi", () => api);
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import RecupCareCard from "@/components/leads/RecupCareCard";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root, container;
async function mount(enabled) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RecupCareCard leadId="L1" enabled={enabled} />
      </QueryClientProvider>);
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return container;
}
const text = () => container.textContent;
const button = (label) => [...container.querySelectorAll("button")].find((b) => b.textContent.trim() === label);

afterEach(() => { act(() => root.unmount()); container.remove(); vi.clearAllMocks(); });

const TRACK = {
  ok: true, today: "2026-12-29", cap_limit: 182, homes: [{ id: "F1", name: "Test Home", home_number: "1" }],
  outside_homes: [{ id: "H1", name: "Outside One" }],
  track: { id: "T1", status: "in_stay", home_kind: "outside_home", recup_home_id: "H1", intake_date: "2026-12-20",
    admission_date: "2026-12-21", prior_cap_days: 0, cap_used: 91, discharge_date: null, updated_at: "x" },
  authorizations: [{ id: "A1", kind: "initial", status: "approved", start_date: "2026-12-21", end_date: "2027-03-21" }],
  events: [{ id: "E1", event_type: "started", created_at: "2026-12-20T10:00:00Z" }],
  due: [{ kind: "htns_referral", label: "x", open_date: "2026-12-20", due_date: "2026-12-23" }],
};

describe("RecupCareCard", () => {
  it("disabled: renders nothing and asks nothing", async () => {
    await mount(false);
    expect(container.innerHTML).toBe("");
    expect(api.getTrack).not.toHaveBeenCalled();
  });
  it("no track yet: offers to start it", async () => {
    api.getTrack.mockResolvedValue({ ok: true, today: "2026-12-29", homes: [], outside_homes: [], track: null });
    await mount(true);
    expect(button("Start Recuperative Care track")).toBeTruthy();
  });
  it("with a track: due item, cap, authorization and history render", async () => {
    api.getTrack.mockResolvedValue(TRACK);
    await mount(true);
    expect(text()).toContain("Housing Transition Navigation referral");
    expect(text()).toContain("Overdue, was due");
    expect(text()).toContain("91 of 182 days used");
    expect(text()).toContain("Track started");
    expect(text()).toContain("(91 days)");
  });
  it("recording a duty calls recup_record through the API", async () => {
    api.getTrack.mockResolvedValue(TRACK);
    api.recordDuty.mockResolvedValue(TRACK);
    await mount(true);
    await act(async () => { button("HTNS referral sent").click(); });
    expect(api.recordDuty).toHaveBeenCalledWith("L1", "htns_referral", null, null);
  });
});
