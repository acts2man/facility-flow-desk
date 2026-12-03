// @vitest-environment jsdom
// What the overseer sees when the rules request fails or never returns. The chain is real: useOverseerRules (injected transport) ->
// guidedVisitFor -> WalkthroughEntryView. A request that errors, is refused, returns junk or NEVER RETURNS must end on the old WalkthroughForm,
// not on a blank screen. (Before the timeout was added, a request that never returned left guided=null forever and the entry rendered nothing.)
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/components/overseer/WalkthroughForm", () => ({ default: () => <div data-testid="walkthrough-form">FORM</div> }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: async () => ({ data: null, error: null }) } }));

import { useOverseerRules } from "@/hooks/useOverseerRules";
import { guidedVisitFor } from "@/lib/overseerAccess";
import WalkthroughEntryView from "@/components/overseer/WalkthroughEntryView";

const Guided = () => <div data-testid="guided">GUIDED</div>;
function Harness({ transport, timeoutMs = 60, role = "home_overseer" }) {
  const { rules, loading } = useOverseerRules({ transport, timeoutMs });
  return <WalkthroughEntryView guided={guidedVisitFor({ role, rules, loading })} GuidedComponent={Guided} facilityId="f1" isPractice={false} />;
}
async function run(transport, ms = 250, props = {}) {
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><Harness transport={transport} {...props} /></QueryClientProvider>); });
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const out = { form: !!host.querySelector('[data-testid="walkthrough-form"]'), guided: !!host.querySelector('[data-testid="guided"]'), text: host.textContent };
  act(() => root.unmount()); host.remove();
  return out;
}

describe("rules request fails: the overseer ends on WalkthroughForm, never a blank screen", () => {
  it("the request NEVER RETURNS: after the timeout, WalkthroughForm", async () => {
    const r = await run(() => new Promise(() => {}));
    expect(r.form).toBe(true); expect(r.guided).toBe(false);
  });
  it("while the request is still pending the screen says Loading, it is not blank", async () => {
    const r = await run(() => new Promise(() => {}), 10, { timeoutMs: 5000 });
    expect(r.text).toMatch(/loading/i); expect(r.form).toBe(false);
  });
  it("the request throws, rejects, is refused, or returns junk: WalkthroughForm", async () => {
    for (const t of [async () => { throw new Error("boom"); }, () => Promise.reject(new Error("net")), async () => ({ ok: false, error: "no" }), async () => null, async () => ({ ok: true }), async () => "x"]) {
      const r = await run(t, 100);
      expect(r.form).toBe(true); expect(r.guided).toBe(false);
    }
  });
  it("a good answer with the switch on gives GuidedVisit; with it off, WalkthroughForm", async () => {
    let r = await run(async () => ({ ok: true, rules: { "page_open.visit_guide": "true" } }), 100);
    expect(r.guided).toBe(true); expect(r.form).toBe(false);
    r = await run(async () => ({ ok: true, rules: { "page_open.visit_guide": "false" } }), 100);
    expect(r.form).toBe(true);
  });
  it("a slow but good answer inside the timeout still counts", async () => {
    const r = await run(() => new Promise((res) => setTimeout(() => res({ ok: true, rules: { "page_open.visit_guide": "true" } }), 30)), 200, { timeoutMs: 120 });
    expect(r.guided).toBe(true);
  });
});
