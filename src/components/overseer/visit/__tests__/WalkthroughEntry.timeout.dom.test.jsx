// @vitest-environment jsdom
// WalkthroughEntry's wait limit (4 seconds), with fake timers. The entry must fail to the PLAIN FORM, never to a spinner, and must never jump
// to the guided screen later in the same visit.
//   (a) the reads never answer              -> the plain form is on screen after 4 seconds, and the guided screen never appears
//   (b) the reads answer at 1 second "true" -> the guided screen
//   (c) the reads answer at 6 seconds       -> the plain form stays (the late answer is ignored)
//   (d) the switch is off                   -> the markup is identical to WalkthroughForm's own
// plus: a failed read and a wrong-shaped answer also give the plain form.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));

// A tiny store so the mocked hooks re-render when a test "answers" a read later.
const store = vi.hoisted(() => {
  const s = { accessLoading: true, access: null, rulesLoading: true, rules: null, rulesCalls: 0, listeners: new Set() };
  s.set = (patch) => { Object.assign(s, patch); s.listeners.forEach((l) => l()); };
  return s;
});
vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, actualUser: { id: "u1" } }) }));
vi.mock("@/hooks/useOverseerAccess", async () => {
  const React = await import("react");
  return { useOverseerAccess: () => {
    const [, bump] = React.useReducer((n) => n + 1, 0);
    React.useEffect(() => { store.listeners.add(bump); return () => store.listeners.delete(bump); }, []);
    return { loading: store.accessLoading, access: store.access };
  } };
});
vi.mock("@/hooks/useOverseerRules", async () => {
  const React = await import("react");
  return { useOverseerRules: () => {
    const [, bump] = React.useReducer((n) => n + 1, 0);
    React.useEffect(() => { store.listeners.add(bump); return () => store.listeners.delete(bump); }, []);
    store.rulesCalls += 1;
    return { rules: store.rules, loading: store.rulesLoading };
  } };
});
vi.mock("@/lib/overseerPortalApi", async (orig) => ({
  ...(await orig()),
  newClientKey: () => "ck", walkthroughItemsList: async () => ({ ok: true, items: [] }), walkthroughStart: async () => ({ ok: false, error: "x" }),
  saveAnswers: async () => ({ ok: true }), setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: async () => ({ ok: true }), visitGet: async () => ({ ok: false }), visitSetOverReason: async () => ({ ok: true }),
}));
vi.mock("@/components/overseer/visit/GuidedVisit", () => ({ default: () => <div data-testid="guided" /> }));

import WalkthroughEntry, { ENTRY_WAIT_MS } from "@/components/overseer/WalkthroughEntry";
import WalkthroughForm from "@/components/overseer/WalkthroughForm";

let host; let root;
const props = { facilityId: "f1", isPractice: false, careHome: { name: "Her Home", home_number: "5" } };
const OVERSEER = { portal_open: true, is_overseer: true };
const ON = { "page_open.visit_guide": "true" };
const tid = (id) => host.querySelector(`[data-testid="${id}"]`);
const plain = () => host.textContent.includes("Walkthrough date");
async function tick(ms) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function render(node) {
  host = document.createElement("div"); document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(node); });
  await tick(0);
}
async function answer(patch) { await act(async () => { store.set(patch); }); await tick(0); }

beforeEach(() => {
  vi.useFakeTimers();
  store.set({ accessLoading: true, access: null, rulesLoading: true, rules: null, rulesCalls: 0 });
  window.localStorage.clear();
});
afterEach(async () => { if (root) await act(async () => { root.unmount(); }); host?.remove(); root = null; vi.useRealTimers(); document.body.innerHTML = ""; });

describe("(a) reads that never answer", () => {
  it("the access read never answers: Loading until 4 seconds, then the plain form; the guided screen never appears", async () => {
    await render(<WalkthroughEntry {...props} />);
    expect(ENTRY_WAIT_MS).toBe(4000);
    expect(tid("walkthrough-entry-loading")).toBeTruthy();
    await tick(3900);
    expect(tid("walkthrough-entry-loading")).toBeTruthy();
    expect(plain()).toBe(false);
    await tick(200);
    expect(tid("walkthrough-entry-loading")).toBeNull();
    expect(plain()).toBe(true);
    expect(tid("guided")).toBeNull();
    await tick(60000);
    expect(plain()).toBe(true);
  });
  it("access answered (an overseer) but the switch read never answers: the plain form after 4 seconds", async () => {
    await render(<WalkthroughEntry {...props} />);
    await answer({ accessLoading: false, access: OVERSEER });
    expect(tid("walkthrough-entry-loading")).toBeTruthy(); // waiting for the switch
    await tick(4100);
    expect(plain()).toBe(true);
    expect(tid("guided")).toBeNull();
  });
});

describe("(b) reads that answer in time", () => {
  it("both answer at 1 second with the switch on: the guided screen", async () => {
    await render(<WalkthroughEntry {...props} />);
    await tick(1000);
    await answer({ accessLoading: false, access: OVERSEER, rulesLoading: false, rules: ON });
    expect(tid("guided")).toBeTruthy();
    expect(plain()).toBe(false);
    await tick(10000); // the timer does not undo it
    expect(tid("guided")).toBeTruthy();
  });
  it("a switch answered at 1 second as off: the plain form, and it stays", async () => {
    await render(<WalkthroughEntry {...props} />);
    await tick(1000);
    await answer({ accessLoading: false, access: OVERSEER, rulesLoading: false, rules: { "page_open.visit_guide": "false" } });
    expect(plain()).toBe(true);
    await tick(10000);
    expect(plain()).toBe(true);
  });
});

describe("(c) reads that answer too late", () => {
  it("the answers come at 6 seconds with the switch on: the plain form stays, no jump", async () => {
    await render(<WalkthroughEntry {...props} />);
    await tick(4100);
    expect(plain()).toBe(true);
    await answer({ accessLoading: false, access: OVERSEER, rulesLoading: false, rules: ON });
    await tick(2000);
    expect(plain()).toBe(true);
    expect(tid("guided")).toBeNull();
  });
  it("only the switch is late (access answered at once): the plain form at 4 seconds and the late 'true' is ignored", async () => {
    await render(<WalkthroughEntry {...props} />);
    await answer({ accessLoading: false, access: OVERSEER });
    await tick(4100);
    expect(plain()).toBe(true);
    await answer({ rulesLoading: false, rules: ON });
    await tick(3000);
    expect(plain()).toBe(true);
    expect(tid("guided")).toBeNull();
  });
  it("the form is not remounted when the late answer arrives (what she typed stays)", async () => {
    await render(<WalkthroughEntry {...props} />);
    await tick(4100);
    const input = host.querySelector('input[type="date"]');
    expect(input).toBeTruthy();
    await answer({ accessLoading: false, access: OVERSEER, rulesLoading: false, rules: ON });
    expect(host.querySelector('input[type="date"]')).toBe(input); // the very same element
  });
});

describe("failed or wrong-shaped answers", () => {
  it.each([
    ["no usable access answer", { accessLoading: false, access: null }],
    ["a wrong-shaped access answer", { accessLoading: false, access: "overseer" }],
    ["an access answer for someone who is not an overseer", { accessLoading: false, access: { portal_open: true, is_leadership: true }, rulesLoading: false, rules: ON }],
    ["an overseer whose switch read failed (null)", { accessLoading: false, access: OVERSEER, rulesLoading: false, rules: null }],
    ["an overseer whose switch answer is the wrong shape", { accessLoading: false, access: OVERSEER, rulesLoading: false, rules: { "page_open.visit_guide": { on: true } } }],
    ["an overseer whose switch answer is a list", { accessLoading: false, access: OVERSEER, rulesLoading: false, rules: ["page_open.visit_guide"] }],
  ])("%s gives the plain form at once, with no waiting", async (_n, patch) => {
    await render(<WalkthroughEntry {...props} />);
    await answer(patch);
    expect(plain()).toBe(true);
    expect(tid("guided")).toBeNull();
    expect(tid("walkthrough-entry-loading")).toBeNull();
  });
});

describe("(d) switch off: today's markup", () => {
  it("is byte for byte what WalkthroughForm draws on its own", async () => {
    await render(<WalkthroughForm {...props} />);
    await tick(50);
    const direct = host.innerHTML;
    await act(async () => { root.unmount(); }); host.remove(); root = null;
    window.localStorage.clear();
    store.set({ accessLoading: false, access: OVERSEER, rulesLoading: false, rules: { "page_open.visit_guide": "false" } });
    await render(<WalkthroughEntry {...props} />);
    await tick(50);
    expect(host.innerHTML).toBe(direct);
    expect(direct.length).toBeGreaterThan(50);
  });
  it("and so is the markup after the wait limit, when nothing answered", async () => {
    await render(<WalkthroughForm {...props} />);
    await tick(50);
    const direct = host.innerHTML;
    await act(async () => { root.unmount(); }); host.remove(); root = null;
    window.localStorage.clear();
    store.set({ accessLoading: true, access: null, rulesLoading: true, rules: null });
    await render(<WalkthroughEntry {...props} />);
    await tick(4100);
    expect(host.innerHTML).toBe(direct);
  });
});
