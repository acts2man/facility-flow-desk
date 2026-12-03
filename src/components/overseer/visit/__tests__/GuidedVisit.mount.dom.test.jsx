// @vitest-environment jsdom
// The REAL Slice2Mounts.WalkthroughEntry (S10, PR #1379) finds this GuidedVisit file by its glob and mounts it when guided=true,
// and still mounts WalkthroughForm when guided=false. Only the data layer is mocked.
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true } }) }));
vi.mock("@/components/overseer/WalkthroughForm", () => ({ default: () => <div data-testid="walkthrough-form" /> }));
vi.mock("@/lib/overseerPortalApi", () => ({
  newClientKey: () => "k", walkthroughItemsList: async () => ({ ok: true, items: [] }),
  walkthroughStart: async () => ({ ok: false }), stampArrival: async () => ({ ok: false }), stampDeparture: async () => ({ ok: false }),
  saveAnswers: async () => ({ ok: true }), submitWalkthrough: async () => ({ ok: false }),
}));

import { WalkthroughEntry, SLICE2_SCREENS_PRESENT } from "@/components/overseer/Slice2Mounts";

async function mount(node) {
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(node); });
  // The guided screen is lazy-loaded: wait (up to 5 s) for something to render rather than guessing a delay.
  for (let i = 0; i < 100 && !host.textContent && !host.firstChild; i++) await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

describe("Slice2Mounts finds GuidedVisit", () => {
  it("the glob sees the file", () => expect(SLICE2_SCREENS_PRESENT.guidedVisit).toBe(true));
  it("guided=true mounts the guided visit with the props the entry passes", async () => {
    const r = await mount(<WalkthroughEntry guided={true} facilityId="f1" isPractice={false} careHome={{ name: "Her Home" }} onDone={() => {}} />);
    expect(r.host.textContent).toMatch(/Start visit/);
    expect(r.host.querySelector('[data-testid="walkthrough-form"]')).toBeNull();
    r.unmount();
  });
  it("guided=false still mounts WalkthroughForm", async () => {
    const r = await mount(<WalkthroughEntry guided={false} facilityId="f1" isPractice={false} />);
    expect(r.host.querySelector('[data-testid="walkthrough-form"]')).toBeTruthy();
    r.unmount();
  });
});
