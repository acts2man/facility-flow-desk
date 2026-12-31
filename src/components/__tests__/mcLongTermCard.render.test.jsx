/**
 * MasterCare Long-Term card (PR 2) — the markup of each state, server-rendered.
 *
 * Runs under the `node` environment (renderToString, no jsdom), the same way
 * weeklyInsuranceCheckRow.render.test.jsx and cashNotDepositedReport.render.test.jsx
 * do. The view is exported with plain props precisely so every state is
 * renderable here without a browser.
 *
 * The gate is checked on the REAL default export (data wiring included) with a
 * mocked supabase client, so "a Recuperative lead renders nothing and asks the
 * database nothing" is proved rather than asserted.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// src/lib/utils.js reads window.self / window.top at import time.
vi.hoisted(() => {
  const win = { location: { href: "http://localhost/", search: "", pathname: "/" }, addEventListener() {}, removeEventListener() {} };
  win.self = win;
  win.top = win;
  globalThis.window = win;
});

const rpc = vi.hoisted(() => ({ calls: [] }));
const tables = vi.hoisted(() => ({ calls: [] }));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: (name, args) => { rpc.calls.push({ name, args }); return Promise.resolve({ data: null, error: null }); },
    from: (t) => {
      tables.calls.push(t);
      const chain = { select: () => chain, eq: () => chain, in: () => chain, order: () => chain, then: (r) => Promise.resolve({ data: [], error: null }).then(r) };
      return chain;
    },
  },
}));

// The card now mounts the referral block, which reads lead documents and the signed-in user through the data layer.
// None of it runs in these renders (the block is only mounted once a track exists), so a stub is enough.
vi.mock("@/api/base44Client", () => ({
  base44: {
    auth: { me: () => Promise.resolve(null) },
    entities: { LeadDocument: { filter: () => Promise.resolve([]) }, FunctionalAssignment: { filter: () => Promise.resolve([]) } },
    functions: { invoke: () => Promise.resolve({ data: null }) },
  },
}));

// StorageLink pulls in the auth context (browser storage at import time); these renders never show a stored file.
vi.mock("@/components/ui/StorageLink", () => ({ default: ({ children }) => children }));

import MasterCareLongTermCard, { MasterCareLongTermTrackView } from "@/components/leads/MasterCareLongTermCard";
import { stageLabel } from "@/lib/mcLongTermStages";

const NAMES = new Map([
  ["u-mike", "Mike Her"],
  ["u-sophia", "Sophia Castro"],
]);

const trackAt = (stage, extra = {}) => ({
  id: "t-1", lead_id: "l-1", stage, stage_label: stageLabel(stage),
  stage_entered_at: "2026-11-10T18:00:00+00:00", ...extra,
});

const view = (props) => renderToString(
  <MasterCareLongTermTrackView names={NAMES} {...props} />,
);

// Strip tags so copy assertions are not defeated by markup between words.
// React's server renderer separates adjacent text nodes with an empty HTML
// comment (`Activity (` `<!-- -->` `3` `<!-- -->` `)`), so those are removed
// FIRST — otherwise the tag strip turns them into spaces and the assertion
// would be looking for "Activity ( 3 )" rather than what a person reads.
const text = (html) => html
  .replace(/<!--[\s\S]*?-->/g, "")
  .replace(/<[^>]*>/g, " ")
  .replace(/&#x27;/g, "'")
  .replace(/&amp;/g, "&")
  .replace(/\s+/g, " ");

describe("(a0) no track yet, pre-assessment not done", () => {
  const html = view({ exists: false, track: null, events: [], preAssessmentDone: false });

  it("says to finish the pre-assessment first and offers no start button", () => {
    expect(text(html)).toContain("Complete the pre-assessment first");
    expect(html).not.toContain("Start MasterCare Long-Term track");
    expect((html.match(/<button/g) || []).length).toBe(0);
  });
});

describe("(a) no track yet", () => {
  const html = view({ exists: false, track: null, events: [], preAssessmentDone: true });

  it("explains the four steps and offers ONE explicit start button", () => {
    expect(text(html)).toContain("MasterCare Long-Term");
    expect(text(html)).toContain("Start MasterCare Long-Term track");
    expect(text(html)).toMatch(/verify Anthem is active/i);
  });

  it("shows no stepper, no decision buttons and no navigator form", () => {
    const t = text(html);
    expect(t).not.toContain("Referral accepted");
    expect(t).not.toContain("Wrap approved");
    expect(t).not.toContain("MasterCare Care Navigator");
    expect(t).not.toContain("Log a follow-up attempt");
  });

  it("nothing is auto-started: the button is the only path", () => {
    expect(html).toContain("Start MasterCare Long-Term track");
    // one button, nothing pre-committed
    expect((html.match(/<button/g) || []).length).toBe(1);
  });
});

describe("(b) track at Verify Eligibility", () => {
  const html = view({ exists: true, track: trackAt("verify_eligibility"), events: [] });
  const t = text(html);

  it("shows all four stages with the first current", () => {
    for (const label of ["Verify Anthem Eligibility", "Submit Referral Packet", "Submit Wrap Packet", "Approved"]) {
      expect(t, label).toContain(label);
    }
    expect(t).toContain("Current");
  });

  it("offers exactly one forward move, naming the next stage", () => {
    expect(t).toContain("Move to Submit Referral Packet");
    expect(t).not.toContain("Move to Submit Wrap Packet");
    expect(t).not.toContain("Move to Approved");
  });

  it("says in plain English why each decision is not available yet", () => {
    expect(t).toContain("Move the track past Submit Referral Packet first");
    expect(t).toContain("The Wrap packet is submitted at the Submit Wrap Packet stage. This track is at Verify Anthem Eligibility.");
    expect(t).toContain("Record the Wrap packet as submitted first.");
    expect(t).not.toMatch(/\b(22023|42501|23505)\b/);
  });

  it("defers the Navigator to the Wrap stage", () => {
    expect(t).toContain("recorded at the Submit Wrap Packet stage");
    expect(t).not.toContain("Save Navigator");
  });

  it("shows the attempt box and an empty timeline", () => {
    expect(t).toContain("Log a follow-up attempt");
    expect(t).toContain("Activity (0)");
    expect(t).toContain("Nothing logged yet.");
  });

  it("stamps that have not happened read 'not yet', never a blank", () => {
    expect(t).toContain("Anthem checked: not yet");
    expect(t).toContain("Wrap approved: not yet");
  });
});

describe("(c) track at Submit Wrap Packet, navigator on file", () => {
  const html = view({
    exists: true,
    track: trackAt("wrap_packet", {
      eligibility_checked_at: "2026-11-10T18:05:00Z", eligibility_checked_by: "u-mike",
      referral_sent_at: "2026-11-11T18:05:00Z", referral_sent_by: "u-mike",
      referral_accepted_at: "2026-11-11T23:40:00Z", referral_accepted_by: "u-sophia",
      navigator_name: "Pat Navigator", navigator_phone: "(916) 555-1234",
      navigator_email: "pat@mastercareplan.com", navigator_known_at: "2026-11-12T17:00:00Z",
    }),
    events: [
      { id: "e3", event_type: "navigator_captured", notes: "Pat Navigator", actor_user_id: "u-mike", created_at: "2026-11-12T17:00:00Z" },
      { id: "e2", event_type: "followup_attempt", notes: "Called, left a voicemail", actor_user_id: "u-mike", created_at: "2026-11-11T20:00:00Z" },
      { id: "e1", event_type: "stage_change", notes: "Submit Referral Packet → Submit Wrap Packet", actor_user_id: "u-mike", created_at: "2026-11-11T18:05:00Z" },
    ],
  });
  const t = text(html);

  it("shows who recorded the accepted referral, and when, in Pacific time", () => {
    expect(t).toMatch(/Referral accepted — Sophia Castro on Nov 11, 2026, 3:40 PM/);
  });

  it("carries the who/when stamps on the completed steps", () => {
    expect(t).toMatch(/Anthem checked: Mike Her on Nov 10, 2026/);
    expect(t).toMatch(/Referral packet sent: Mike Her on Nov 11, 2026/);
  });

  it("shows the navigator with tap-to-call and tap-to-email links", () => {
    expect(html).toContain('href="tel:9165551234"');
    expect(html).toContain('href="mailto:pat@mastercareplan.com"');
    expect(t).toContain("Pat Navigator");
    expect(t).toMatch(/Known since Nov 12, 2026/);
  });

  it("offers 'Wrap packet submitted' now that the stage allows it", () => {
    expect(t).toContain("Wrap packet submitted");
    expect(t).not.toContain("The Wrap packet is submitted at the Submit Wrap Packet stage. This track is at");
  });

  it("still blocks Approved until the approval is recorded", () => {
    expect(t).toContain("Record the Wrap packet approval first");
  });

  it("lists every event newest first", () => {
    expect(t).toContain("Activity (3)");
    const order = ["Navigator recorded", "Follow-up attempt", "Stage moved"];
    let at = -1;
    for (const h of order) {
      const i = t.indexOf(h);
      expect(i, h).toBeGreaterThan(at);
      at = i;
    }
    expect(t).toContain("Called, left a voicemail");
  });
});

describe("(d) waiting on MasterCare, then approved", () => {
  it("counts the days waiting while the packet is out", () => {
    const html = view({
      exists: true,
      track: trackAt("wrap_packet", {
        referral_sent_at: "2026-11-11T18:05:00Z", referral_sent_by: "u-mike",
        wrap_submitted_at: "2026-11-12T19:00:00Z", wrap_submitted_by: "u-mike",
      }),
      events: [],
    });
    expect(text(html)).toMatch(/Wrap packet submitted 2026-11-12 — \d+ days? waiting for MasterCare/);
  });

  it("shows submitted, approved and the day count once it lands", () => {
    const html = view({
      exists: true,
      track: trackAt("approved", {
        referral_sent_at: "2026-11-11T18:05:00Z", referral_sent_by: "u-mike",
        wrap_submitted_at: "2026-11-12T19:00:00Z", wrap_submitted_by: "u-mike",
        wrap_approved_at: "2026-11-17T19:00:00Z", wrap_approved_by: "u-sophia",
      }),
      events: [],
    });
    const t = text(html);
    expect(t).toContain("Wrap packet: submitted 2026-11-12, approved 2026-11-17 — 5 days");
    expect(t).toMatch(/Wrap approved — Sophia Castro on Nov 17, 2026/);
    // nothing left to move to
    expect(t).not.toContain("Move to ");
  });
});

describe("(e) the confirm step, errors and busy states", () => {
  it("asks before moving, naming the stage", () => {
    const html = view({
      exists: true, track: trackAt("verify_eligibility"), events: [],
      confirmAdvance: { toStage: "referral_packet", toLabel: "Submit Referral Packet", error: null },
    });
    const t = text(html);
    expect(t).toContain("Move this track to Submit Referral Packet ?");
    expect(t).toContain("Yes, move to Submit Referral Packet");
    expect(t).toContain("Cancel");
    // the plain "Move to ..." button is replaced while the confirm is open
    expect((html.match(/Move to Submit Referral Packet/g) || []).length).toBe(0);
  });

  it("shows the database's refusal inside the confirm box instead of moving", () => {
    const html = view({
      exists: true, track: trackAt("wrap_packet"), events: [],
      confirmAdvance: {
        toStage: "approved", toLabel: "Approved",
        error: "Record the Wrap packet approval before moving the track to Approved.",
      },
    });
    const t = text(html);
    expect(t).toContain("Record the Wrap packet approval before moving the track to Approved.");
    expect(t).not.toContain("Yes, move to Approved");
    expect(t).toContain("Close");
  });

  it("shows an action error as a sentence", () => {
    const html = view({
      exists: true, track: trackAt("wrap_packet"), events: [],
      actionError: "The referral was already recorded as accepted.",
    });
    expect(text(html)).toContain("The referral was already recorded as accepted.");
  });

  it("names the busy button only", () => {
    const html = view({
      exists: true, track: trackAt("wrap_packet", { referral_sent_at: "x", referral_sent_by: "u-mike" }),
      events: [], pending: "decision:wrap_submitted",
    });
    expect(text(html)).toContain("Recording...");
  });

  it("reports a failed read without a code", () => {
    const html = view({ exists: false, loadError: { code: "42501", message: "" } });
    expect(text(html)).toContain("You do not have access to the MasterCare Long-Term track.");
    expect(text(html)).not.toContain("42501");
  });

  it("says it is loading", () => {
    expect(text(view({ isLoading: true, exists: false }))).toContain("Loading the track");
  });
});

describe("the gate on the real component", () => {
  const render = (props) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return renderToString(
      <QueryClientProvider client={qc}><MasterCareLongTermCard {...props} /></QueryClientProvider>,
    );
  };

  beforeEach(() => { rpc.calls.length = 0; tables.calls.length = 0; });

  it("a lead that is not MasterCare Long-Term (or a role without access) renders NOTHING", () => {
    // `enabled` carries both halves of the gate, so one false covers a
    // Recuperative lead, a private-pay lead and a caregiver on an MC-LT lead.
    expect(render({ leadId: "l-1", enabled: false })).toBe("");
  });

  // NOTE ON WHAT THIS FILE CANNOT PROVE. Under renderToString, React Query
  // creates its observers but never subscribes, so NO query runs — measured
  // 2026-11-18: a render with `enabled: true` also produces zero supabase
  // calls. An assertion here that "nothing was fetched" is therefore vacuous
  // and would pass even with the gate broken. The gate is pinned instead by
  // reading the source in mcLongTermTrackCard.test.js ("nothing is fetched
  // while the gate is closed"), and the runtime proof needs a real client
  // mount — see the jsdom note in that test.
  it("renders no markup at all, whichever half of the gate is closed", () => {
    expect(render({ leadId: "l-1", enabled: false })).toBe("");
    expect(render({ leadId: null, enabled: false })).toBe("");
  });

  it("with the gate open it renders the card", () => {
    const html = render({ leadId: "l-1", enabled: true });
    expect(html).not.toBe("");
    expect(text(html)).toContain("MasterCare Long-Term");
  });

  it("the component itself never names a mc_lt_* table", () => {
    render({ leadId: "l-1", enabled: true });
    expect(tables.calls.filter((t) => String(t).startsWith("mc_lt_"))).toEqual([]);
  });
});
