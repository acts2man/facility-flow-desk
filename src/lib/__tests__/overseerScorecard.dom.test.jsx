// @vitest-environment jsdom
// Renders the real ScorecardPage against the contract-shaped stub transport.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import ScorecardPage from "@/components/overseer/scorecard/ScorecardPage";
import { setScorecardTransport } from "@/lib/overseerScorecardApi";
import { createScorecardStub, STUB_RULES } from "@/lib/__fixtures__/scorecardStub";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root, host;
const tick = async (ms = 0) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
async function mount(stub, props = { facilityId: "f1", isPractice: false }) {
  setScorecardTransport(stub);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<ScorecardPage {...props} />); });
  await tick(); await tick();
}
const q = (sel) => host.querySelector(sel);
const qa = (sel) => [...host.querySelectorAll(sel)];
async function click(sel) { await act(async () => { q(sel).dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function typeInto(sel, value) {
  const el = q(sel);
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
beforeEach(() => { try { window.localStorage.clear(); } catch { /* none */ } });
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  if (host) host.remove();
  root = host = null;
  setScorecardTransport(null);
});

describe("(a) three kinds render", () => {
  it("7, 6 and 8 rows; rating-only rows have no status control; STF-3 opens N/A; every row has a Computed from line", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    expect(qa('[data-testid^="row-"]')).toHaveLength(7);
    for (const [tab, n] of [["facility", 6], ["staff", 8]]) {
      await click(`[data-testid="tab-${tab}"]`);
      await tick(); await tick();
      expect(qa(`[data-testid="kind-${tab}"] [data-testid^="row-"]`)).toHaveLength(n);
    }
    // rating only
    expect(q('[data-testid="row-RES-7"]')).not.toBeNull();
    expect(q('[data-testid="status-RES-7"]')).toBeNull();
    expect(q('[data-testid="status-FAC-6"]')).toBeNull();
    expect(q('[data-testid="status-STF-8"]')).toBeNull();
    expect(q('[data-testid="status-RES-1"]')).not.toBeNull();
    // STF-3 opens N/A
    expect(q('[data-testid="status-STF-3-na"]').getAttribute("aria-pressed")).toBe("true");
    expect(q('[data-testid="status-RES-1-na"]').getAttribute("aria-pressed")).toBe("false");
    // computed line on every row
    const rows = qa('[data-testid^="row-"]');
    expect(rows).toHaveLength(21);
    for (const r of rows) expect(r.textContent).toContain("Computed from:");
    expect(q('[data-testid="computed-RES-1"]').textContent).toBe("Computed from: STUB QUESTION W-RES-1-a Met (10)");
    // the notes box is on each kind
    expect(qa('[data-testid^="notes-"]')).toHaveLength(3);
  });
});

describe("(b) the chip", () => {
  it("shows at a difference of 3, not at 2; the threshold is read from the rules", async () => {
    const stub = createScorecardStub(); // RES-1 computed Met = 10 points
    await mount(stub);
    await click('[data-testid="rating-RES-1-8"]');
    expect(q('[data-testid="chip-RES-1"]')).toBeNull(); // 10 vs 8 = 2
    await click('[data-testid="rating-RES-1-7"]');
    expect(q('[data-testid="chip-RES-1"]').textContent).toBe("differs by 3");
    await click('[data-testid="status-RES-1-na"]');
    expect(q('[data-testid="chip-RES-1"]')).toBeNull(); // N/A hides rating and chip
  });
  it("changing the stub's threshold changes the behavior", async () => {
    const stub = createScorecardStub({ rules: { ...STUB_RULES, item_gap_chip_threshold: 2 } });
    await mount(stub);
    await click('[data-testid="rating-RES-1-8"]');
    expect(q('[data-testid="chip-RES-1"]').textContent).toBe("differs by 2");
  });
  it("the chip never blocks: Submit still goes to the server", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    await click('[data-testid="rating-RES-1-1"]');
    expect(q('[data-testid="chip-RES-1"]')).not.toBeNull();
    expect(q('[data-testid="submit-resident"]').disabled).toBe(false);
  });
});

describe("(c) warnings on draft, blockers on Submit, nothing blocked on the client", () => {
  it("out-of-band rating: a hint at once, the server's warning after the draft save, the server's blockers on Submit", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    await click('[data-testid="status-RES-1-met"]');
    await click('[data-testid="rating-RES-1-4"]');
    expect(q('[data-testid="hint-RES-1"]').textContent).toContain("outside the usual range");
    expect(q('[data-testid="reason-RES-1"]')).not.toBeNull();
    await tick(900); // the debounce
    expect(stub.calls.some((c) => c.name === "scorecard_save")).toBe(true);
    expect(q('[data-testid="warning-RES-1"]').textContent).toBe("SERVER: rating 4 does not fit met.");
    // submit with the other rows empty: the client lets it through, the server answers with blockers
    expect(q('[data-testid="submit-resident"]').disabled).toBe(false);
    await click('[data-testid="submit-resident"]');
    await tick(); await tick();
    expect(stub.calls.filter((c) => c.name === "scorecard_submit")).toHaveLength(1);
    expect(q('[data-testid="blocker-RES-1"]').textContent).toContain("do not agree");
    expect(q('[data-testid="blocker-RES-2"]').textContent).toContain("needs an answer");
    expect(q('[data-testid="score-result"]')).toBeNull();
  });
});

async function fillResident(stub) {
  for (const [i, st] of [[1, "met"], [2, "needs_attention"], [3, "not_met"], [4, "met"], [5, "met"], [6, "met"]]) {
    await click(`[data-testid="status-RES-${i}-${st}"]`);
    await click(`[data-testid="rating-RES-${i}-${st === "met" ? 9 : st === "needs_attention" ? 5 : 1}"]`);
  }
  await click('[data-testid="rating-RES-7-8"]');
  await tick(900);
  return stub;
}

describe("(d) basis label and the server's scores", () => {
  it("the label shows when basis is monday, and after Submit the server's scores come back unchanged", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    expect(q('[data-testid="basis-label"]').textContent).toBe("Based on Monday's answers");
    await fillResident(stub);
    await click('[data-testid="submit-resident"]');
    await tick(); await tick();
    const res = q('[data-testid="score-result"]');
    expect(res).not.toBeNull();
    expect(res.textContent).toContain("Computed score: 6.4");
    expect(res.textContent).toContain("Your score: 7.25");
    expect(res.textContent).toContain("Gap: 0.85");
    expect(res.textContent).toContain("Items counted: 6");
    expect(res.textContent).toContain("Based on Monday's answers");
    expect(res.textContent).toContain("STUB LABEL RES-7: 8");
  });
  it("no label when basis is latest", async () => {
    const stub = createScorecardStub({ basis: "latest" });
    await mount(stub);
    expect(q('[data-testid="basis-label"]')).toBeNull();
    expect(host.textContent).not.toContain("Based on Monday");
  });
  it("no_walkthrough:true shows a calm notice, no label, no chips, and the form still works", async () => {
    const stub = createScorecardStub({ noWalkthrough: true });
    await mount(stub);
    expect(q('[data-testid="no-walkthrough"]').textContent).toContain("no submitted walkthrough");
    expect(q('[data-testid="basis-label"]')).toBeNull();
    await click('[data-testid="rating-RES-1-1"]');
    expect(q('[data-testid="chip-RES-1"]')).toBeNull();
    expect(q('[data-testid="submit-resident"]').disabled).toBe(false);
  });
  it("practice sends no facility id", async () => {
    const stub = createScorecardStub();
    await mount(stub, { facilityId: "f1", isPractice: true });
    const start = stub.calls.find((c) => c.name === "scorecard_start");
    expect(start.args.p_facility_id).toBeNull();
    expect(host.textContent.toLowerCase()).toContain("practice");
  });
});
