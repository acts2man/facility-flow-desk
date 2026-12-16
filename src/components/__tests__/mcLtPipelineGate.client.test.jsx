/**
 * @vitest-environment jsdom
 *
 * MasterCare Long-Term on the pipeline — (b) and (c) of this PR's definition,
 * proved by mounting the REAL /pipeline page in a DOM and counting requests.
 *
 *   (b) opening either screen makes exactly ONE new request for track stages,
 *       however many leads are shown;
 *   (c) a lead on any other payer, and any login outside canUseMcLtTrack(),
 *       shows exactly what it shows today and makes NO mc_lt request.
 *
 * WHY A REAL MOUNT, AND NOT renderToString. Measured during PR 2 (#1066): under
 * a server render React Query creates its observers but never subscribes, so NO
 * query runs — an SSR assertion of "nothing was fetched" passes whether the
 * gate works or not. So this file does what a browser does: createRoot into a
 * real node, inside act(), and watches the mocked Supabase client.
 *
 * Both directions are asserted, because only the pair proves a gate rather than
 * mere silence: the disallowed seats make ZERO rpc calls, and the allowed seat
 * makes exactly ONE — the same one — for 3 leads and for 120.
 *
 * `@vitest-environment jsdom` above gives a DOM to THIS FILE ONLY; vitest.config.js
 * stays on "node" for every other test file.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const MC_LT_ALIAS = "70391de7-21d5-4c81-b4b4-7f87b6a7b02b";
const RECUP_ALIAS = "4ed10c09-bb96-4097-a3a7-c1602e15a875";
const PRIVATE_ALIAS = "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629";

const state = vi.hoisted(() => ({
  rpc: [],              // every supabase.rpc call the page made
  entities: [],         // every base44 entity read
  leads: [],
  role: null,
}));

// The track reader. Answers from state.leads so the mock cannot disagree with
// what the page is rendering.
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: (name, args) => {
      state.rpc.push({ name, args });
      const ids = new Set(args?.p_lead_ids || []);
      const rows = state.leads
        .filter((l) => ids.has(l.id) && l.payer_alias_id === MC_LT_ALIAS && l.hasTrack)
        .map((l) => ({
          lead_id: l.id, stage: "wrap_packet", stage_label: "Submit Wrap Packet",
          navigator_known_at: null, wrap_submitted_at: null, wrap_approved_at: null,
          referral_sent_at: null, last_attempt_at: null,
          stage_entered_at: "2026-11-18T18:00:00+00:00",
        }));
      return Promise.resolve({ data: rows, error: null });
    },
    from: (table) => {
      state.entities.push(`supabase:${table}`);
      return { select: () => Promise.resolve({ data: [], error: null }) };
    },
  },
}));

const ALIASES = [
  { id: MC_LT_ALIAS, alias: "MasterCare Long-Term", canonical: "mastercare_long_term" },
  { id: RECUP_ALIAS, alias: "MasterCare Recuperative", canonical: "mastercare_recuperative" },
  { id: PRIVATE_ALIAS, alias: "Private Pay (Full Private Pay)", canonical: "private_pay_full_private_pay" },
];

vi.mock("@/api/base44Client", () => {
  const entity = (name, rows = () => []) => ({
    list: () => { state.entities.push(name); return Promise.resolve(rows()); },
    filter: () => { state.entities.push(`${name}.filter`); return Promise.resolve(rows()); },
    update: () => Promise.resolve({}),
    create: () => Promise.resolve({}),
  });
  const base44 = {
    auth: { me: () => Promise.resolve({ id: "u-1", email: "zz@example.com", role: "user" }) },
    entities: {
      Lead: entity("Lead", () => state.leads),
      LeadEvent: entity("LeadEvent"),
      Resident: entity("Resident"),
      Assignment: entity("Assignment"),
      BillingProfile: entity("BillingProfile"),
      PlacementDecision: entity("PlacementDecision"),
      Bed: entity("Bed"),
      Room: entity("Room"),
      Facility: entity("Facility"),
      PayerAlias: entity("PayerAlias", () => ALIASES),
      FunctionalAssignment: entity("FunctionalAssignment"),
    },
  };
  return { base44, default: base44 };
});

vi.mock("@/lib/AuthContext", () => ({
  useAuth: () => ({
    functionalRole: state.role,
    additionalRoles: [],
    tabAccess: [],
    user: { id: "u-1", role: "user" },
    isAuthReady: true,
  }),
}));

vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));

import Pipeline from "@/pages/Pipeline";

/** n leads: every third is MasterCare Long-Term, the rest Recuperative/private. */
function makeLeads(n, { withTrack = true } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    first_name: "ZZ", last_name: `Lead${i}`,
    status: "lead",
    stage_entered_at: "2026-11-18T18:00:00+00:00",
    last_activity_at: "2026-11-18T18:00:00+00:00",
    created_date: "2026-11-18T18:00:00+00:00",
    payer_alias_id: i % 3 === 0 ? MC_LT_ALIAS : i % 3 === 1 ? RECUP_ALIAS : PRIVATE_ALIAS,
    hasTrack: withTrack,
  }));
}

const trackCalls = () => state.rpc.filter((c) => String(c.name).startsWith("mc_lt"));

let container;
let root;

async function mountPipeline(view) {
  window.localStorage.setItem("pipeline_view", view);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <Pipeline />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  // Settle properly rather than flushing a fixed number of times. The track
  // read cannot even START until the leads AND the payer aliases have landed,
  // so a fixed flush count would make "nothing was fetched" a race the test
  // could win by accident. Each turn is a real macrotask, and the loop runs on
  // past the point the page stops loading so a LATE request would still be
  // caught.
  for (let i = 0; i < 25; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  }
  if (container.innerHTML.includes("animate-spin")) {
    throw new Error("the pipeline never finished loading — the mocks did not resolve");
  }
  return container.innerHTML;
}

beforeEach(() => {
  state.rpc.length = 0;
  state.entities.length = 0;
  state.leads = makeLeads(3);
  state.role = null;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  window.localStorage.clear();
});

describe("(c) gate CLOSED — a login outside the five roles", () => {
  // home_director, caregiver and "no functional role at all" are real seats
  // that open /pipeline today.
  for (const role of ["home_director", "caregiver", "accounting_manager", "compliance_manager", null]) {
    it(`makes NO mc_lt request as ${role ?? "no role"} (Work list)`, async () => {
      state.role = role;
      await mountPipeline("worklist");
      expect(trackCalls()).toEqual([]);
    });
  }

  it("makes NO mc_lt request on the Board either", async () => {
    state.role = "home_director";
    await mountPipeline("board");
    expect(trackCalls()).toEqual([]);
  });

  it("does not even read the payer-alias list — no request this PR added", async () => {
    state.role = "home_director";
    await mountPipeline("worklist");
    expect(state.entities).not.toContain("PayerAlias");
  });

  it("renders the leads, and no chip anywhere", async () => {
    state.role = "home_director";
    const html = await mountPipeline("worklist");
    expect(html).toContain("ZZ Lead0");             // the page still works
    expect(html).not.toContain("MasterCare Long-Term");
    expect(html).not.toContain("MC-LT");
  });
});

describe("(b) gate OPEN — exactly ONE request, whatever the list length", () => {
  for (const role of ["placement_agent", "resident_services_coordinator", "executive_director", "app_manager", "office_manager"]) {
    it(`asks once as ${role}`, async () => {
      state.role = role;
      await mountPipeline("worklist");
      expect(trackCalls()).toHaveLength(1);
      expect(trackCalls()[0].name).toBe("mc_lt_track_list");
    });
  }

  it("ONE request for 3 leads and ONE for 120 — the count does not scale", async () => {
    state.role = "placement_agent";
    await mountPipeline("worklist");
    expect(trackCalls()).toHaveLength(1);
    const forThree = trackCalls()[0].args.p_lead_ids.length;

    await act(async () => { root.unmount(); });
    container.remove();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    state.rpc.length = 0;
    state.leads = makeLeads(120);

    await mountPipeline("worklist");
    expect(trackCalls()).toHaveLength(1);
    expect(trackCalls()[0].args.p_lead_ids.length).toBeGreaterThan(forThree);
  });

  it("the Board asks once too", async () => {
    state.role = "placement_agent";
    await mountPipeline("board");
    expect(trackCalls()).toHaveLength(1);
  });

  it("Focus asks once too", async () => {
    state.role = "placement_agent";
    await mountPipeline("focus");
    expect(trackCalls()).toHaveLength(1);
  });

  it("sends ONLY the MasterCare Long-Term lead ids, and nothing but ids", async () => {
    state.role = "placement_agent";
    state.leads = makeLeads(9);
    await mountPipeline("worklist");
    const { args } = trackCalls()[0];
    expect(Object.keys(args)).toEqual(["p_lead_ids"]);
    const sent = new Set(args.p_lead_ids);
    for (const l of state.leads) {
      expect(sent.has(l.id), `${l.last_name} ${l.payer_alias_id}`).toBe(l.payer_alias_id === MC_LT_ALIAS);
    }
    // and the ids are sorted, which is what keeps the query key stable
    expect(args.p_lead_ids).toEqual([...args.p_lead_ids].sort());
  });

  it("asks for NOTHING when no lead on the page is MasterCare Long-Term", async () => {
    state.role = "placement_agent";
    state.leads = makeLeads(3).map((l) => ({ ...l, payer_alias_id: RECUP_ALIAS }));
    await mountPipeline("worklist");
    expect(trackCalls()).toEqual([]);
  });

  it("filtering and sorting the Work list do NOT cause a second request", async () => {
    // This is the real reason the hook keys on the normalised id list and the
    // page passes its FULL lead set: the Work list narrows and re-orders rows
    // downstream of the fetch, so neither can change the query key.
    state.role = "placement_agent";
    state.leads = makeLeads(9);
    await mountPipeline("worklist");
    expect(trackCalls()).toHaveLength(1);

    const input = container.querySelector('input[placeholder^="Filter by name"]');
    expect(input).toBeTruthy();
    for (const value of ["Lead3", "Lead", "zzz", ""]) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        setter.call(input, value);
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 0));
      });
    }
    for (let i = 0; i < 10; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    }
    expect(trackCalls()).toHaveLength(1);
  });

  it("never uses the per-lead reader on a list screen", async () => {
    state.role = "placement_agent";
    await mountPipeline("worklist");
    expect(state.rpc.map((c) => c.name)).not.toContain("mc_lt_track_get");
  });
});

describe("(a) the chip, on screen", () => {
  it("shows the stage on the MasterCare Long-Term row and on nothing else", async () => {
    state.role = "placement_agent";
    state.leads = makeLeads(3);                       // Lead0 = MC-LT, 1 & 2 are not
    const html = await mountPipeline("worklist");
    expect(html).toContain("MasterCare Long-Term: Submit Wrap Packet");
    // Exactly ONE chip for three leads. Counted on the rendered text node
    // (`>MasterCare…`) rather than the raw string, because the chip's own
    // title= attribute repeats the same words for the hover text.
    expect(html.match(/>MasterCare Long-Term: /g)).toHaveLength(1);
    expect(html.match(/title="MasterCare Long-Term: /g)).toHaveLength(1);
  });

  it("shows 'not started' for a MasterCare Long-Term lead with no track yet", async () => {
    state.role = "placement_agent";
    state.leads = makeLeads(3, { withTrack: false });
    const html = await mountPipeline("worklist");
    expect(html).toContain("MC-LT: not started");
    expect(html).not.toContain("MasterCare Long-Term: Submit Wrap Packet");
    // still ONE request: the lead is MC-LT, it simply has no track row
    expect(trackCalls()).toHaveLength(1);
  });

  it("the Board card shows it too", async () => {
    state.role = "placement_agent";
    const html = await mountPipeline("board");
    expect(html).toContain("MasterCare Long-Term: Submit Wrap Packet");
  });
});
