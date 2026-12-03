// @vitest-environment jsdom
// The REAL Slice2Mounts.WalkthroughEntry (not stubbed), against the tree as it is: while GuidedVisit.jsx does not exist, switch-on falls back
// to WalkthroughForm. When the file lands this test switches to asserting that the guided screen is the one mounted.
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/components/overseer/WalkthroughForm", () => ({ default: (p) => <div data-testid="walkthrough-form">FORM[{String(p.facilityId)}]</div> }));

import { WalkthroughEntry, SLICE2_SCREENS_PRESENT } from "@/components/overseer/Slice2Mounts";

async function mount(node) {
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(node); });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

describe("real WalkthroughEntry", () => {
  it.skipIf(SLICE2_SCREENS_PRESENT.guidedVisit)("GuidedVisit.jsx absent: switch on still shows WalkthroughForm", async () => {
    const r = await mount(<WalkthroughEntry guided={true} facilityId="f1" isPractice={false} />);
    expect(r.host.querySelector('[data-testid="walkthrough-form"]')).toBeTruthy();
    r.unmount();
  });
  it("switch off shows WalkthroughForm whether or not the file exists", async () => {
    const r = await mount(<WalkthroughEntry guided={false} facilityId="f1" isPractice={false} />);
    expect(r.host.querySelector('[data-testid="walkthrough-form"]')).toBeTruthy();
    r.unmount();
  });
  it("guided=null (rules loading) shows a Loading line, not a blank", async () => {
    const r = await mount(<WalkthroughEntry guided={null} facilityId="f1" />);
    expect(r.host.textContent).toMatch(/Loading/);
    r.unmount();
  });
});
