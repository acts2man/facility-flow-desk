// @vitest-environment jsdom
// WalkthroughEntry when the switch says "guided" but the guided screen's CODE (a lazy chunk) is slow, fails, or breaks. She must always be able to
// work: every one of those ends on the plain checklist, never on a spinner or the app-wide error page.
//   (a) the code never loads         -> Loading until GUIDED_LOAD_MS (8 s), then the plain form; a late arrival is ignored (no jump)
//   (b) the code fails to load       -> the plain form at once
//   (c) the code loads in time       -> the guided screen; the limit does not fire later
//   (d) the switch is off            -> markup identical to WalkthroughForm's own, and the guided code is never requested
//   (e) the guided screen shows, then crashes -> the plain form, and her on-phone draft is untouched (the plain form reads the same record)
// The lazy import is re-evaluated per test (vi.resetModules), because React.lazy remembers the first outcome of its import.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { saveDraft, walkthroughDraftId, weekStartOf } from "@/lib/overseerWalkthroughLogic";
import { todayLA } from "@/lib/dateLA";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));

// What the mocked guided chunk does when it is imported: "ok" | "never" | "reject" | "crash-later". `late` lets a test finish a "never" load by hand.
const ctl = vi.hoisted(() => ({ mode: "ok", imports: 0, release: null, draftKey: null, draftValue: null, crash: null }));
vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, actualUser: { id: "u1" } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true, is_overseer: true } }) }));
const rulesState = vi.hoisted(() => ({ on: true }));
vi.mock("@/hooks/useOverseerRules", () => ({
  useOverseerRules: () => ({ rules: { "page_open.visit_guide": rulesState.on ? "true" : "false" }, loading: false }),
}));
vi.mock("@/lib/overseerPortalApi", async (orig) => ({
  ...(await orig()),
  newClientKey: () => "ck", walkthroughItemsList: async () => ({ ok: true, items: [] }), walkthroughStart: async () => ({ ok: false, error: "x" }),
  saveAnswers: async () => ({ ok: true }), setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: async () => ({ ok: true }), visitGet: async () => ({ ok: false }), visitSetOverReason: async () => ({ ok: true }),
}));
// Registered per test with vi.doMock (not vi.mock): a hoisted vi.mock factory is evaluated once and its result cached, so a later test could not
// change what the "chunk" does. doMock + resetModules makes every test's import a fresh one.
function mockGuidedChunk() {
  vi.doMock("@/components/overseer/visit/GuidedVisit", async () => {
    const React = await import("react");
    ctl.imports += 1;
    if (ctl.mode === "never") await new Promise((resolve) => { ctl.release = resolve; }); // pending until a test releases it (or never)
    if (ctl.mode === "reject") throw new Error("Failed to fetch dynamically imported module");
    function Guided() {
      const [boom, setBoom] = React.useState(false);
      ctl.crash = () => setBoom(true);
      if (boom) throw new Error("guided screen crashed");
      return <div data-testid="guided" />;
    }
    return { default: Guided };
  });
}

let host; let root; let Entry; let Constants; let Form;
const props = { facilityId: "f1", isPractice: false, careHome: { name: "Her Home", home_number: "5" } };
const tid = (id) => host.querySelector(`[data-testid="${id}"]`);
const plain = () => host.textContent.includes("Walkthrough date");
async function tick(ms) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function load(mode, { on = true } = {}) {
  ctl.mode = mode; ctl.imports = 0; ctl.release = null; rulesState.on = on;
  vi.resetModules();
  mockGuidedChunk();
  const mod = await import("@/components/overseer/WalkthroughEntry");
  Entry = mod.default; Constants = mod;
  Form = (await import("@/components/overseer/WalkthroughForm")).default;
}
async function mount(node) {
  host = document.createElement("div"); document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(node); });
  await tick(0);
}

beforeEach(() => { vi.useFakeTimers(); window.localStorage.clear(); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(async () => {
  if (root) await act(async () => { root.unmount(); });
  host?.remove(); root = null; vi.useRealTimers(); vi.restoreAllMocks(); document.body.innerHTML = "";
});

describe("(a) the guided code never loads", () => {
  it("the limit is 8 seconds, longer than the 4-second read wait", async () => {
    await load("ok");
    expect(Constants.GUIDED_LOAD_MS).toBe(8000);
    expect(Constants.GUIDED_LOAD_MS).toBeGreaterThan(Constants.ENTRY_WAIT_MS);
  });
  it("Loading until the limit, then the plain form; it never reaches the guided screen, and a late arrival is ignored", async () => {
    await load("never");
    await mount(<Entry {...props} />);
    expect(ctl.imports).toBe(1); // the code was requested
    expect(tid("walkthrough-entry-loading")).toBeTruthy();
    expect(plain()).toBe(false);
    await tick(7900);
    expect(tid("walkthrough-entry-loading")).toBeTruthy(); // still waiting just before the limit
    expect(plain()).toBe(false);
    await tick(200); // 8.1 s
    expect(tid("walkthrough-entry-loading")).toBeNull();
    expect(plain()).toBe(true);
    expect(tid("guided")).toBeNull();

    // The chunk finally arrives, long after: nothing changes on screen (the choice is fixed for the visit).
    await act(async () => { ctl.release?.(); });
    await tick(5000);
    expect(plain()).toBe(true);
    expect(tid("guided")).toBeNull();
  });
  it("the plain form is mounted ONCE after the limit: later renders do not remount it", async () => {
    await load("never");
    await mount(<Entry {...props} />);
    await tick(8100);
    const input = host.querySelector("input, button, textarea, [data-testid]");
    expect(plain()).toBe(true);
    await tick(10000);
    expect(plain()).toBe(true);
    expect(host.querySelector("input, button, textarea, [data-testid]")).toBe(input); // same DOM node: not remounted by any later tick
  });
});

describe("(b) the guided code fails to load", () => {
  it("a rejected import gives the plain form, not the app-wide error page", async () => {
    await load("reject");
    await mount(<Entry {...props} />);
    expect(plain()).toBe(true);
    expect(tid("guided")).toBeNull();
    expect(tid("walkthrough-entry-loading")).toBeNull();
  });
  it("it stays on the plain form (no retry loop) after more time passes", async () => {
    await load("reject");
    await mount(<Entry {...props} />);
    await tick(20000);
    expect(plain()).toBe(true);
    expect(ctl.imports).toBe(1);
  });
});

describe("(c) the guided code loads in time", () => {
  it("the guided screen shows, and the 8-second limit never fires afterwards", async () => {
    await load("ok");
    await mount(<Entry {...props} />);
    expect(tid("guided")).toBeTruthy();
    expect(plain()).toBe(false);
    await tick(30000);
    expect(tid("guided")).toBeTruthy();
    expect(plain()).toBe(false);
  });
  it("a load that takes 5 seconds (inside the limit) still ends on the guided screen", async () => {
    await load("never");
    await mount(<Entry {...props} />);
    await tick(5000);
    expect(tid("walkthrough-entry-loading")).toBeTruthy();
    await act(async () => { ctl.release?.(); });
    await tick(0);
    expect(tid("guided")).toBeTruthy();
    await tick(10000);
    expect(tid("guided")).toBeTruthy();
    expect(plain()).toBe(false);
  });
});

describe("(d) the switch is off", () => {
  it("the markup is identical to WalkthroughForm's own, and the guided code is never requested", async () => {
    await load("ok", { on: false });
    await mount(<Entry {...props} />);
    const viaEntry = host.innerHTML;
    expect(ctl.imports).toBe(0);
    expect(plain()).toBe(true);
    await act(async () => { root.unmount(); }); host.remove(); root = null;
    await mount(<Form {...props} />);
    expect(host.innerHTML).toBe(viaEntry);
  });
});

describe("(e) the guided screen shows, then breaks", () => {
  it("hands over to the plain form and leaves her on-phone draft exactly as the guided screen saved it", async () => {
    await load("ok");
    // The record the guided screen and the plain form share: person + home + this week. The boundary must not touch it.
    const id = walkthroughDraftId({ userId: "u1", facilityId: "f1", isPractice: false, weekStart: weekStartOf(todayLA()) });
    saveDraft(window.localStorage, id, { v: 1, wtId: "w1", answers: { item1: { status: "met" } }, stepIndex: 2, savedAt: 1 });
    const before = JSON.stringify(window.localStorage);
    await mount(<Entry {...props} />);
    expect(tid("guided")).toBeTruthy();
    await act(async () => { ctl.crash(); });
    await tick(0);
    expect(tid("guided")).toBeNull();
    // The plain form found the shared draft and offers to continue it (instead of the blank "Walkthrough date" start screen).
    expect(host.textContent).toContain("You have a walkthrough saved on this phone.");
    expect(host.textContent).toContain("Continue saved walkthrough");
    expect(JSON.stringify(window.localStorage)).toBe(before);
    await tick(20000);
    expect(host.textContent).toContain("Continue saved walkthrough"); // stays put
  });
});
