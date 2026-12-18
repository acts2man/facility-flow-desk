// @vitest-environment jsdom
// WalkthroughEntry: where a walkthrough opens. The guided visit opens ONLY for an overseer when page_open.visit_guide is on; every other answer
// (off, missing, a failed or malformed read, not an overseer) opens today's plain checklist, and with the switch off the markup is EXACTLY what
// WalkthroughForm draws on its own (a byte-for-byte comparison against the real WalkthroughForm).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));

const st = vi.hoisted(() => ({
  access: { portal_open: true, is_overseer: true }, accessLoading: false,
  rules: { "page_open.visit_guide": "false" }, rulesLoading: false, rulesCalls: 0,
}));
vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, actualUser: { id: "u1" } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: st.accessLoading, access: st.access }) }));
vi.mock("@/hooks/useOverseerRules", () => ({ useOverseerRules: () => { st.rulesCalls += 1; return { rules: st.rules, loading: st.rulesLoading }; } }));
vi.mock("@/lib/overseerPortalApi", async (orig) => ({
  ...(await orig()),
  newClientKey: () => "ck", walkthroughItemsList: async () => ({ ok: true, items: [] }), walkthroughStart: async () => ({ ok: false, error: "x" }),
  saveAnswers: async () => ({ ok: true }), setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: async () => ({ ok: true }), visitGet: async () => ({ ok: false }), visitSetOverReason: async () => ({ ok: true }),
}));
vi.mock("@/components/overseer/visit/GuidedVisit", () => ({ default: (p) => <div data-testid="guided" data-facility={p.facilityId} data-practice={String(!!p.isPractice)} /> }));

import WalkthroughEntry from "@/components/overseer/WalkthroughEntry";
import WalkthroughForm from "@/components/overseer/WalkthroughForm";

let host; let root;
async function settle() { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); }); }
async function render(node) {
  host = document.createElement("div"); document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(node); });
  await settle();
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return host;
}
const tid = (id) => host.querySelector(`[data-testid="${id}"]`);
const props = { facilityId: "f1", isPractice: false, careHome: { name: "Her Home", home_number: "5" } };

beforeEach(() => { st.access = { portal_open: true, is_overseer: true }; st.accessLoading = false; st.rules = { "page_open.visit_guide": "false" }; st.rulesLoading = false; st.rulesCalls = 0; window.localStorage.clear(); });
afterEach(async () => { if (root) await act(async () => { root.unmount(); }); host?.remove(); root = null; document.body.innerHTML = ""; });

describe("switch off or unreadable: today's plain checklist", () => {
  it.each([
    ["off (\"false\")", { "page_open.visit_guide": "false" }],
    ["off (boolean false)", { "page_open.visit_guide": false }],
    ["missing", { "page_open.mar_check": "true" }],
    ["a failed read (null)", null],
    ["a malformed value", { "page_open.visit_guide": "yes" }],
    ["the word TRUE in capitals", { "page_open.visit_guide": "TRUE" }],
  ])("%s opens WalkthroughForm and never the guided visit", async (_n, rules) => {
    st.rules = rules;
    await render(<WalkthroughEntry {...props} />);
    expect(tid("guided")).toBeNull();
    expect(host.textContent).toContain("Walkthrough date"); // the plain form's start screen
  });
  it("with the switch off the markup is byte-for-byte what WalkthroughForm draws on its own", async () => {
    await render(<WalkthroughForm {...props} />);
    const direct = host.innerHTML;
    await act(async () => { root.unmount(); }); host.remove(); root = null;
    window.localStorage.clear();
    await render(<WalkthroughEntry {...props} />);
    expect(host.innerHTML).toBe(direct);
    expect(direct.length).toBeGreaterThan(50);
  });
  it("a login that is not an overseer opens the plain form even when the switch is on, and reads no switch at all", async () => {
    st.access = { portal_open: true, is_leadership: true };
    st.rules = { "page_open.visit_guide": "true" };
    await render(<WalkthroughEntry {...props} />);
    expect(tid("guided")).toBeNull();
    expect(host.textContent).toContain("Walkthrough date");
    expect(st.rulesCalls).toBe(0);
  });
  it("no access answer at all opens the plain form", async () => {
    st.access = null;
    st.rules = { "page_open.visit_guide": "true" };
    await render(<WalkthroughEntry {...props} />);
    expect(tid("guided")).toBeNull();
  });
});

describe("switch on: the guided visit", () => {
  it.each([["the string \"true\"", "true"], ["boolean true", true]])("%s opens the guided visit with the same props", async (_n, v) => {
    st.rules = { "page_open.visit_guide": v };
    await render(<WalkthroughEntry {...props} isPractice />);
    expect(tid("guided")).toBeTruthy();
    expect(tid("guided").dataset).toMatchObject({ facility: "f1", practice: "true" });
    expect(host.textContent).not.toContain("Walkthrough date");
  });
  it("shows Loading, and neither screen, until the rules have answered", async () => {
    st.rules = null; st.rulesLoading = true;
    await render(<WalkthroughEntry {...props} />);
    expect(tid("walkthrough-entry-loading")).toBeTruthy();
    expect(tid("guided")).toBeNull();
    expect(host.textContent).not.toContain("Walkthrough date");
  });
  it("the choice is made once: flipping the switch while she is on the screen does not swap it", async () => {
    st.rules = { "page_open.visit_guide": "false" };
    await render(<WalkthroughEntry {...props} />);
    expect(tid("guided")).toBeNull();
    st.rules = { "page_open.visit_guide": "true" };
    await act(async () => { root.render(<WalkthroughEntry {...props} />); });
    await settle();
    expect(tid("guided")).toBeNull();
    expect(host.textContent).toContain("Walkthrough date");
  });
});
