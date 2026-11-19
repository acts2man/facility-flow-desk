/**
 * @vitest-environment jsdom
 *
 * MasterCare Long-Term card — the gate, proved by a REAL CLIENT MOUNT.
 *
 * WHY THIS FILE EXISTS SEPARATELY FROM mcLongTermCard.render.test.jsx.
 * That file uses renderToString, and a server render CANNOT prove anything
 * about fetching: React Query creates its observers but never subscribes, so
 * no query runs there at all. Measured 2026-11-18 — an SSR render with
 * `enabled: true` also produces zero supabase calls, which means an SSR
 * assertion of "nothing was fetched" passes whether the gate works or not.
 *
 * So this file mounts the component the way a browser does — createRoot into a
 * real DOM node, inside act() so effects and React Query's subscriptions
 * actually run — and watches the mocked Supabase client.
 *
 * It asserts BOTH directions, because only the pair proves the gate rather
 * than mere silence:
 *   enabled=false -> NOT ONE supabase.from and NOT ONE supabase.rpc call;
 *   enabled=true  -> from("user_profile") and rpc("mc_lt_track_get") both fire.
 *
 * The `@vitest-environment jsdom` docblock above gives a DOM to THIS FILE
 * ONLY; vitest.config.js stays on "node" for the other 351 test files.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const calls = vi.hoisted(() => ({ from: [], rpc: [] }));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    // The track read. Answers "no track yet" so the card settles on its
    // first state instead of staying in a loading branch.
    rpc: (name, args) => {
      calls.rpc.push({ name, args });
      return Promise.resolve({
        data: { ok: true, exists: false, track: null, events: [] },
        error: null,
      });
    },
    // useUserNamesById's read. `await supabase.from(t).select(cols)` — so
    // select() resolves directly.
    from: (table) => {
      calls.from.push(table);
      return { select: () => Promise.resolve({ data: [], error: null }) };
    },
  },
}));

import MasterCareLongTermCard from "@/components/leads/MasterCareLongTermCard";

const LEAD_ID = "11111111-1111-4111-8111-111111111111";

let container;
let root;

/** Mount for real: createRoot into the document, flushed inside act(). */
async function mount(props) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MasterCareLongTermCard {...props} />
      </QueryClientProvider>,
    );
  });
  // A second flush, so any query that WOULD start has had its turn. Without
  // this an assertion of "nothing fetched" could just be winning a race.
  await act(async () => { await Promise.resolve(); });
  return container.innerHTML;
}

beforeEach(() => {
  calls.from.length = 0;
  calls.rpc.length = 0;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

describe("client mount, gate CLOSED (enabled = false)", () => {
  it("makes NO supabase.from call at all — user_profile is never read", async () => {
    await mount({ leadId: LEAD_ID, enabled: false });
    expect(calls.from).toEqual([]);
  });

  it("and no RPC either", async () => {
    await mount({ leadId: LEAD_ID, enabled: false });
    expect(calls.rpc).toEqual([]);
  });

  it("renders nothing into the DOM", async () => {
    expect(await mount({ leadId: LEAD_ID, enabled: false })).toBe("");
  });

  it("stays silent across a re-render, not just the first paint", async () => {
    await mount({ leadId: LEAD_ID, enabled: false });
    await mount({ leadId: LEAD_ID, enabled: false });
    expect(calls.from).toEqual([]);
    expect(calls.rpc).toEqual([]);
  });
});

describe("client mount, gate OPEN (enabled = true)", () => {
  // The mirror case. Without it, the assertions above would also pass if the
  // component were broken and fetched nothing ever.
  it("DOES read user_profile for the who/when names", async () => {
    await mount({ leadId: LEAD_ID, enabled: true });
    expect(calls.from).toContain("user_profile");
  });

  it("DOES call mc_lt_track_get for the track", async () => {
    await mount({ leadId: LEAD_ID, enabled: true });
    expect(calls.rpc.map((c) => c.name)).toContain("mc_lt_track_get");
    expect(calls.rpc[0].args).toMatchObject({ p_lead_id: LEAD_ID });
  });

  it("and renders the card", async () => {
    const html = await mount({ leadId: LEAD_ID, enabled: true });
    expect(html).not.toBe("");
    expect(html).toContain("MasterCare Long-Term");
  });
});

describe("client mount, no leadId", () => {
  it("fetches nothing even with the role half open", async () => {
    await mount({ leadId: null, enabled: true });
    expect(calls.rpc).toEqual([]); // useMcLtTrack also requires a leadId
  });
});
