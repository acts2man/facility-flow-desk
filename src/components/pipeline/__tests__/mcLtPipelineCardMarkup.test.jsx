/**
 * MC-LT track PR 3, review fix 2 — a lead that is NOT MasterCare Long-Term
 * renders from PipelineCard EXACTLY as it did before this PR.
 *
 * WHY A HASH. The fix is that the care-level Badge keeps its original markup:
 * the flex wrapper that lays the track chip out beside it is added ONLY when
 * `isMcLt` is true. The honest proof of "byte-identical" is to compare the
 * whole rendered card against the pre-PR component, so the SHA-256 of each
 * baseline render is pinned below rather than 4.8 kB of minified HTML per case.
 *
 * The baselines were produced by rendering the PRE-PR component — the file at
 * the merge-base commit ba73691 (PR #1066's merge, this branch's base) — with
 * exactly the props and leads below. To regenerate after an INTENTIONAL change
 * to this card:
 *
 *   git show ba73691:src/components/pipeline/PipelineCard.jsx \
 *     > src/components/pipeline/__tests__/__baseline.jsx
 *   # render it with the LEADS/props below, sha256 each string, update HASHES,
 *   # then delete __baseline.jsx again.
 *
 * A failure here means a non-MC-LT pipeline card's markup moved. That is
 * either a bug in this PR or a deliberate change that must be re-pinned — it is
 * never something to delete.
 *
 * The structural assertions after the hashes say the same thing in a form a
 * reviewer can read without running anything, and they are what actually
 * localises a failure.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import crypto from "node:crypto";

// src/lib/utils.js reads window.self / window.top at import time (the same
// shim mcLongTermCard.render.test.jsx uses to render under `node`).
vi.hoisted(() => {
  const win = {
    location: { href: "http://localhost/pipeline", search: "", pathname: "/pipeline" },
    addEventListener() {}, removeEventListener() {},
  };
  win.self = win;
  win.top = win;
  globalThis.window = win;
});

import PipelineCard from "@/components/pipeline/PipelineCard";
import PipelineWorkRow from "@/components/pipeline/PipelineWorkRow";

const LEADS = {
  careLevel:   { id: "l1", first_name: "ZZ", last_name: "One",   status: "lead",        care_level: "high",     stage_entered_at: "2026-11-18T18:00:00+00:00", last_activity_at: "2026-11-18T18:00:00+00:00" },
  noCareLevel: { id: "l2", first_name: "ZZ", last_name: "Two",   status: "decision",                            stage_entered_at: "2026-11-18T18:00:00+00:00", last_activity_at: "2026-11-18T18:00:00+00:00" },
  sideLane:    { id: "l3", first_name: "ZZ", last_name: "Three", status: "closed_lost", care_level: "dementia", stage_entered_at: "2026-11-18T18:00:00+00:00", last_activity_at: "2026-11-18T18:00:00+00:00" },
  placed:      { id: "l4", first_name: "ZZ", last_name: "Four",  status: "placed",      care_level: "low",      stage_entered_at: "2026-11-18T18:00:00+00:00", last_activity_at: "2026-11-18T18:00:00+00:00" },
};

// The card prints relative times ("2d ago") and the SLA state, both computed
// from the clock. The original pins were taken at an unrecorded moment, so they
// could never be reproduced and failed on every later day. The clock is now
// frozen, so the hashes below are the PRE-PR component's render AT THIS INSTANT.
const FROZEN_NOW = new Date("2026-11-19T20:00:00Z");
beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(FROZEN_NOW); });
afterAll(() => { vi.useRealTimers(); });

// SHA-256 of the PRE-PR component's render, per lead above, with the clock at
// FROZEN_NOW. See the header.
const HASHES = {
  careLevel:   "6fdfabf46b6a633702ddaefdfda057d4b14611d9190812620abb8dd2f385ad92",
  noCareLevel: "beff1d18e815ffbf6dd6c2c5bcda10c7473d1b2823fc1ac8873028bc7693d377",
  sideLane:    "fa5727a242787355a9d4eff1b183beebfeadc260149cd603aa9e6dc0b1005a82",
  placed:      "30af32f794b3552059a13b9c4e4e1079bb8e108fb13ab63216b9b5fd9064c460",
};

const render = (lead, props = {}) =>
  renderToString(
    <MemoryRouter>
      <PipelineCard
        lead={lead}
        latestUpdate={null}
        laneReason="A reason"
        onWorkingUpdate={() => {}}
        onMoveStage={() => {}}
        onMoveLane={() => {}}
        canDelete
        {...props}
      />
    </MemoryRouter>,
  );

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

// The wrapper this PR introduces. It must appear ONLY on an MC-LT card.
const WRAPPER = '<div class="flex items-center gap-1.5 flex-wrap">';

const entry = {
  lead_id: "x", stage: "wrap_packet", stage_label: "Submit Wrap Packet",
  navigator_known_at: null, wrap_submitted_at: null, wrap_approved_at: null,
  referral_sent_at: null, last_attempt_at: null,
  stage_entered_at: "2026-11-18T18:00:00+00:00",
};

describe("a non-MC-LT card is byte-identical to before this PR", () => {
  for (const [key, lead] of Object.entries(LEADS)) {
    it(`${key}: same bytes with isMcLt false`, () => {
      expect(sha(render(lead, { isMcLt: false, mcLtEntry: null }))).toBe(HASHES[key]);
    });

    it(`${key}: same bytes when the props are omitted entirely`, () => {
      // Every existing caller of this card passes neither prop. The defaults
      // must therefore land on the untouched path too.
      expect(sha(render(lead))).toBe(HASHES[key]);
    });
  }

  it("introduces no wrapper element on a non-MC-LT card", () => {
    for (const [key, lead] of Object.entries(LEADS)) {
      expect(render(lead, { isMcLt: false, mcLtEntry: null }), key).not.toContain(WRAPPER);
      expect(render(lead), key).not.toContain(WRAPPER);
    }
  });

  it("the care badge is still a direct child, not nested in a flex row", () => {
    const html = render(LEADS.careLevel, { isMcLt: false, mcLtEntry: null });
    // The badge follows the SLA row directly, with nothing opened in between.
    expect(html).toMatch(/<\/div><div class="inline-flex items-center rounded-md border[^"]*capitalize bg-orange-50 text-orange-700">high<\/div>/);
  });

  it("and a lead with no care level still renders no badge at all", () => {
    const html = render(LEADS.noCareLevel, { isMcLt: false, mcLtEntry: null });
    expect(html).not.toContain("capitalize");
    expect(html).not.toContain(WRAPPER);
  });
});

describe("an MC-LT card does get the wrapper, and the chip inside it", () => {
  it("wraps the badge and the chip together", () => {
    const html = render(LEADS.careLevel, { isMcLt: true, mcLtEntry: entry });
    expect(html).toContain(WRAPPER);
    expect(html).toContain("MasterCare Long-Term: Submit Wrap Packet");
    expect(html).toContain("high");
    expect(sha(html)).not.toBe(HASHES.careLevel);   // it is deliberately different
  });

  it("an MC-LT lead with no care level still shows the chip", () => {
    const html = render(LEADS.noCareLevel, { isMcLt: true, mcLtEntry: entry });
    expect(html).toContain("MasterCare Long-Term: Submit Wrap Packet");
  });
});

describe("review fix 1, as the card renders it", () => {
  it("open MC-LT lead, no track -> the 'not started' chip", () => {
    const html = render(LEADS.careLevel, { isMcLt: true, mcLtEntry: null });
    expect(html).toContain("MC-LT: not started");
  });

  it("PLACED MC-LT lead, no track -> NO chip", () => {
    const html = render(LEADS.placed, { isMcLt: true, mcLtEntry: null });
    expect(html).not.toContain("MC-LT");
    expect(html).not.toContain("MasterCare Long-Term");
  });

  it("CLOSED-LOST MC-LT lead, no track -> NO chip", () => {
    const html = render(LEADS.sideLane, { isMcLt: true, mcLtEntry: null });
    expect(html).not.toContain("MC-LT");
    expect(html).not.toContain("MasterCare Long-Term");
  });

  it("placed and closed-lost MC-LT leads WITH a track keep the stage chip", () => {
    for (const key of ["placed", "sideLane"]) {
      const html = render(LEADS[key], { isMcLt: true, mcLtEntry: entry });
      expect(html, key).toContain("MasterCare Long-Term: Submit Wrap Packet");
    }
  });
});

// ── the Work-list / Focus row ────────────────────────────────────────────────
// This is where review fix 1 actually bites. A PLACED lead never reaches
// PipelineCard on the Board (the Placed column renders PlacedCard) and is
// excluded from Focus by isFocusable — but it DOES render as a row when
// someone picks "Placed" in the Work list's stage dropdown. A CLOSED – LOST
// lead renders both ways (the Board's side lane uses PipelineCard).
const renderRow = (lead, props = {}) =>
  renderToString(
    <MemoryRouter>
      <PipelineWorkRow
        lead={lead}
        laneReason="A reason"
        onMoveStage={() => {}}
        onMoveLane={() => {}}
        {...props}
      />
    </MemoryRouter>,
  );

describe("review fix 1, as the Work-list row renders it", () => {
  it("open MC-LT lead, no track -> the 'not started' chip", () => {
    expect(renderRow(LEADS.careLevel, { isMcLt: true, mcLtEntry: null })).toContain("MC-LT: not started");
  });

  it("PLACED MC-LT lead, no track -> NO chip and NO leftover wrapper", () => {
    const html = renderRow(LEADS.placed, { isMcLt: true, mcLtEntry: null });
    expect(html).not.toContain("MC-LT");
    expect(html).not.toContain("MasterCare Long-Term");
    // The chip's own element is gone entirely — not an empty div with a margin.
    expect(html).not.toContain('class="mt-1"');
  });

  it("CLOSED-LOST MC-LT lead, no track -> NO chip", () => {
    const html = renderRow(LEADS.sideLane, { isMcLt: true, mcLtEntry: null });
    expect(html).not.toContain("MC-LT");
    expect(html).not.toContain("MasterCare Long-Term");
  });

  it("any status WITH a track keeps the stage chip", () => {
    for (const key of Object.keys(LEADS)) {
      expect(renderRow(LEADS[key], { isMcLt: true, mcLtEntry: entry }), key)
        .toContain("MasterCare Long-Term: Submit Wrap Packet");
    }
  });

  it("a non-MC-LT row renders no chip for any status", () => {
    for (const key of Object.keys(LEADS)) {
      const html = renderRow(LEADS[key], { isMcLt: false, mcLtEntry: null });
      expect(html, key).not.toContain("MC-LT");
      expect(html, key).not.toContain("MasterCare Long-Term");
    }
    // and with the props omitted, which is how every pre-PR caller renders it
    expect(renderRow(LEADS.careLevel)).not.toContain("MC-LT");
  });

  it("the row still shows its own pipeline stage pill, unchanged", () => {
    // The track chip sits BESIDE lead.status, never in place of it.
    expect(renderRow(LEADS.sideLane, { isMcLt: true, mcLtEntry: entry })).toContain("Closed – Lost");
    expect(renderRow(LEADS.placed, { isMcLt: true, mcLtEntry: null })).toContain("Placed");
  });
});
