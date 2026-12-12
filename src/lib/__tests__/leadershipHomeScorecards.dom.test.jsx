// @vitest-environment jsdom
// The one-home Scorecards view: only that home's card, "Not started this week", home 5 shown like any home (owner decision 2026-12-12), nothing that writes.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const access = vi.hoisted(() => ({ value: { loading: false, access: { ok: true, is_leadership: true } } }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => access.value }));

import HomeScorecards from "@/components/overseer/report/HomeScorecards";
import { setReportTransport } from "@/lib/overseerReportApi";
import { makeStubTransport, variantOverview, IDS } from "@/lib/__fixtures__/reportStub";

const SIX = "680bcbeb-a037-46c5-b3b7-3697ede7a6b1";
const SEVEN = "2529ae44-0ab3-4c73-b732-25afae5ea66d";
const FIVE = "55555555-5555-4555-8555-555555555555";
let root, host;
async function render(props) {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => { root.render(<HomeScorecards {...props} />); });
  await act(async () => {});
}
function overviewWithFive() {
  const o = variantOverview();
  o.homes.push({ facility_id: FIVE, home_number: "5", name: "Tester Home", kinds: { staff: structuredClone(o.homes[0].kinds.resident ?? Object.values(o.homes[0].kinds)[0]) } });
  return o;
}
beforeEach(() => { access.value = { loading: false, access: { ok: true, is_leadership: true } }; });
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); root = host = null; setReportTransport(null); });

describe("one home", () => {
  it("shows only that home's card, three kinds, and asks for this Monday's week", async () => {
    const t = makeStubTransport({ overview: overviewWithFive() }); setReportTransport(t);
    await render({ facilityId: SIX });
    const cards = host.querySelectorAll('[data-testid^="home-"]:not([data-testid="home-scorecards"]):not([data-testid="home-scorecards-none"])');
    expect(cards.length).toBe(1);
    expect(cards[0].getAttribute("data-testid")).toBe(`home-${SIX}`);
    expect(cards[0].querySelectorAll('[data-testid^="kind-"]').length).toBe(3);
    expect(t.calls.map((c) => c.name)).toEqual(["scorecard_week_overview"]);
    expect(t.calls[0].args.p_week_start).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
  it("a home with no cards says 'Not started this week'", async () => {
    setReportTransport(makeStubTransport({ overview: variantOverview() }));
    await render({ facilityId: SEVEN });
    expect(host.textContent).toContain("Not started this week");
    expect(host.querySelectorAll('[data-started="false"]').length).toBe(3);
  });
  it("home 5 is shown like any other home (it is the testing home): one request, only its own card", async () => {
    const t = makeStubTransport({ overview: overviewWithFive() }); setReportTransport(t);
    await render({ facilityId: FIVE });
    expect(t.calls.map((c) => c.name)).toEqual(["scorecard_week_overview"]);
    expect(host.querySelector(`[data-testid="home-${FIVE}"]`)).toBeTruthy();
    expect(host.querySelector(`[data-testid="home-${SIX}"]`)).toBeNull();
    expect(host.textContent).not.toContain("No scorecards for this home");
  });
  it("a home the overview does not list says 'No scorecards for this home.'", async () => {
    setReportTransport(makeStubTransport({ overview: variantOverview() }));
    await render({ facilityId: FIVE });
    expect(host.textContent).toContain("No scorecards for this home");
  });
  it("no facility yet: no request, the calm sentence", async () => {
    const t = makeStubTransport({ overview: variantOverview() }); setReportTransport(t);
    await render({ facilityId: null });
    expect(t.calls.length).toBe(0);
    expect(host.textContent).toContain("No scorecards for this home");
  });
  it("renders nothing and asks for nothing unless access.is_leadership", async () => {
    const t = makeStubTransport({ overview: variantOverview() }); setReportTransport(t);
    for (const a of [null, { ok: true, is_leadership: false }, { ok: true, is_overseer: true }]) {
      access.value = { loading: false, access: a };
      await render({ facilityId: SIX });
      expect(host.textContent).toBe("");
      act(() => root.unmount()); host.remove(); root = host = null;
    }
    expect(t.calls.length).toBe(0);
  });
  it("an API error is calm", async () => {
    setReportTransport(makeStubTransport({ fail: "refused" }));
    await render({ facilityId: SIX });
    expect(host.querySelector('[data-testid="report-error"]')).toBeTruthy();
  });
  it("nothing on screen can write: no form, text box, or submit/save control", async () => {
    setReportTransport(makeStubTransport({ overview: variantOverview(), gets: { [IDS.six]: undefined } }));
    await render({ facilityId: SIX });
    expect(host.querySelectorAll("form, input:not([type=checkbox]), textarea:not([readonly])").length).toBe(0);
    // Every button is a week control or an expand toggle; none is an action.
    for (const b of host.querySelectorAll("button")) expect(b.getAttribute("data-testid") || "").toMatch(/^(week-prev|week-next|toggle-\w+)$/);
  });
});
