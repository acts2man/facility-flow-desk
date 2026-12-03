// @vitest-environment jsdom
// Leadership report, rendered for real in a DOM against a stub transport shaped like the recorded responses in
// supabase/tests/scorecard/samples/. Covers contract proofs (a) to (e) of the S6 stream.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const access = vi.hoisted(() => ({ value: { loading: false, access: null } }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => access.value }));

import LeadershipReport from "@/components/overseer/report/LeadershipReport";
import { setReportTransport } from "@/lib/overseerReportApi";
import { IDS, makeStubTransport, variantGet, variantOverview, recordedGetDraft } from "@/lib/__fixtures__/reportStub";

let root, host;
async function render() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<LeadershipReport />); });
  await act(async () => {}); // let the stub promise settle
}
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await act(async () => {}); }
const q = (sel) => host.querySelector(sel);
const leadership = () => { access.value = { loading: false, access: { ok: true, is_leadership: true } }; };

beforeEach(() => leadership());
afterEach(() => {
  if (root) act(() => root.unmount());
  if (host) host.remove();
  root = host = null;
  setReportTransport(null);
});

function stubWithDetails(extra = {}) {
  const t = makeStubTransport({
    overview: variantOverview(),
    gets: {
      [IDS.six]: variantGet(IDS.six, { long: true }),
      [IDS.flagged]: variantGet(IDS.flagged),
      [IDS.draft]: recordedGetDraft,
      ...extra,
    },
  });
  setReportTransport(t);
  return t;
}

describe("(a) week overview", () => {
  it("renders every home with three kinds, marks flagged cards, shows late text", async () => {
    const t = stubWithDetails();
    await render();
    const homes = host.querySelectorAll('[data-testid^="home-"]');
    expect(homes.length).toBe(4);
    for (const h of homes) expect(h.querySelectorAll('[data-testid^="kind-"]').length).toBe(3);
    expect(t.calls[0].name).toBe("scorecard_week_overview");
    expect(t.calls[0].args.p_week_start).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const twelve = q('[data-testid="home-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]');
    expect(twelve.getAttribute("data-flagged")).toBe("true");
    expect(twelve.querySelector('[data-testid="kind-resident"]').getAttribute("data-flagged")).toBe("true");
    expect(twelve.querySelector('[data-testid="kind-resident"] [data-testid="gap-flag"]').textContent).toBe("Gap flagged");
    expect(twelve.querySelector('[data-testid="kind-facility"] [data-testid="late-text"]').textContent).toBe("Late by 2 work days");
    // late_work_days 0 -> no late text
    expect(q('[data-testid="home-680bcbeb-a037-46c5-b3b7-3697ede7a6b1"] [data-testid="late-text"]')).toBeNull();
    expect(q('[data-testid="home-680bcbeb-a037-46c5-b3b7-3697ede7a6b1"]').getAttribute("data-flagged")).toBe("false");
    // a home with no cards still lists three kinds, each not started
    const seven = q('[data-testid="home-2529ae44-0ab3-4c73-b732-25afae5ea66d"]');
    expect(seven.querySelectorAll('[data-started="false"]').length).toBe(3);
  });

  it("shows score, due date, submitted time and the Monday basis label; no-walkthrough notice only when computed is null", async () => {
    stubWithDetails();
    await render();
    const six = q('[data-testid="home-680bcbeb-a037-46c5-b3b7-3697ede7a6b1"] [data-testid="kind-resident"]');
    expect(six.textContent).toContain("Computed: 5.4");
    expect(six.textContent).toContain("Overseer: 5.6");
    expect(six.textContent).toContain("Gap: 0.2");
    expect(six.textContent).toContain("Submitted");
    expect(six.textContent).toContain("Due Fri, Sep 10");
    expect(six.textContent).toContain("Based on Monday's answers");
    expect(six.querySelector('[data-testid="no-walkthrough"]')).toBeNull();
    const noWalk = q('[data-testid="kind-staff"] [data-testid="no-walkthrough"]');
    expect(host.querySelectorAll('[data-testid="no-walkthrough"]').length).toBe(1);
    expect(noWalk.textContent).toContain("No walkthrough was submitted");
    // a draft with null scores does NOT claim "no walkthrough"
    const draftHome = q('[data-testid="home-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"]');
    expect(draftHome.textContent).toContain("In progress");
    expect(draftHome.querySelector('[data-testid="no-walkthrough"]')).toBeNull();
  });

  it("changing the week asks for that Monday", async () => {
    const t = stubWithDetails();
    await render();
    const first = t.calls[0].args.p_week_start;
    await click(q('[data-testid="week-prev"]'));
    const second = t.calls.filter((c) => c.name === "scorecard_week_overview").at(-1).args.p_week_start;
    expect(second).not.toBe(first);
    expect(new Date(`${second}T00:00:00Z`).getUTCDay()).toBe(1);
    expect((new Date(`${first}T00:00:00Z`) - new Date(`${second}T00:00:00Z`)) / 86400000).toBe(7);
  });
});

describe("Monday basis label: only with a computed score", () => {
  const LABEL = "Based on Monday's answers";
  it("draft with no computed score: hidden (even though the database says basis is monday)", async () => {
    const ov = variantOverview();
    const draft = ov.homes.find((h) => h.home_number === "14").kinds.staff;
    expect(draft.status).toBe("draft");
    expect(draft.scores.basis).toBe("monday");
    expect(draft.scores.computed).toBeNull();
    setReportTransport(makeStubTransport({ overview: ov }));
    await render();
    const row = q('[data-testid="home-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"] [data-testid="kind-staff"]');
    expect(row.textContent).not.toContain(LABEL);
    expect(row.querySelector('[data-testid="no-walkthrough"]')).toBeNull();
  });
  it("submitted with no walkthrough: label hidden, calm no-walkthrough notice shown", async () => {
    const ov = variantOverview();
    const card = ov.homes.find((h) => h.home_number === "12").kinds.staff;
    expect(card.status).toBe("submitted");
    expect(card.scores.basis).toBe("monday");
    expect(card.scores.computed).toBeNull();
    setReportTransport(makeStubTransport({ overview: ov }));
    await render();
    const row = q('[data-testid="home-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] [data-testid="kind-staff"]');
    expect(row.textContent).not.toContain(LABEL);
    expect(row.querySelector('[data-testid="no-walkthrough"]').textContent).toContain("No walkthrough was submitted");
  });
  it("submitted with a computed score: label shown", async () => {
    setReportTransport(makeStubTransport({ overview: variantOverview() }));
    await render();
    const row = q('[data-testid="home-680bcbeb-a037-46c5-b3b7-3697ede7a6b1"] [data-testid="kind-resident"]');
    expect(row.textContent).toContain(LABEL);
    const twelve = q('[data-testid="home-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]');
    expect(twelve.querySelector('[data-testid="kind-resident"]').textContent).toContain(LABEL); // flagged, computed 8.1
    expect(twelve.querySelector('[data-testid="kind-facility"]').textContent).toContain(LABEL); // late, computed 5.4
    expect(twelve.querySelector('[data-testid="kind-staff"]').textContent).not.toContain(LABEL); // computed null
  });
});

describe("(b) expanded item table", () => {
  it("shows computed, rating, status, the FULL reason and the notes box", async () => {
    const t = stubWithDetails();
    await render();
    await click(q('[data-testid="home-680bcbeb-a037-46c5-b3b7-3697ede7a6b1"] [data-testid="toggle-resident"]'));
    expect(t.calls.some((c) => c.name === "scorecard_get" && c.args.p_scorecard_id === IDS.six)).toBe(true);
    const table = q('[data-testid="item-table"]');
    expect(table.querySelectorAll("tbody tr").length).toBe(7);
    const r2 = q('[data-testid="item-ZT-R2"]');
    expect(r2.querySelector('[data-col="computed"]').textContent).toBe("Needs attention (5)");
    expect(r2.querySelector('[data-col="rating"]').textContent).toBe("6");
    expect(r2.querySelector('[data-col="status"]').textContent).toBe("Needs attention");
    expect(r2.querySelector('[data-col="reason"]').textContent).toBe(variantGet(IDS.six, { long: true }).answers[1].reason);
    expect(r2.textContent).toContain("Computed from: Test question one; Test question two");
    expect(q('[data-testid="item-ZT-R7"] [data-col="status"]').textContent).toBe("Rating only");
    expect(q('[data-testid="item-ZT-R5"] [data-col="status"]').textContent).toBe("N/A");
    expect(q('[data-testid="notes"]').textContent).toBe("Line one of the notes.\nLine two of the notes.");
  });

  it("an empty notes box says so; collapsing hides the table", async () => {
    stubWithDetails({ [IDS.flagged]: { ...variantGet(IDS.flagged), scorecard: { ...variantGet(IDS.flagged).scorecard, notes: null } } });
    await render();
    const toggle = q('[data-testid="home-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] [data-testid="toggle-resident"]');
    await click(toggle);
    expect(q('[data-testid="notes"]').textContent).toBe("No notes.");
    await click(toggle);
    expect(q('[data-testid="item-table"]')).toBeNull();
  });
});

describe("(c) only leadership, nobody else makes a request", () => {
  const cases = {
    overseer: { loading: false, access: { ok: true, is_overseer: true, is_leadership: false } },
    caregiver: { loading: false, access: { ok: true, is_overseer: false, is_leadership: false, is_maintenance_member: false } },
    "null access": { loading: false, access: null },
    "still loading": { loading: true, access: null },
    "leadership flag missing": { loading: false, access: { ok: true } },
  };
  for (const [name, value] of Object.entries(cases)) {
    it(`${name}: renders nothing and makes no request`, async () => {
      access.value = value;
      const t = makeStubTransport({ overview: variantOverview() });
      setReportTransport(t);
      await render();
      expect(host.innerHTML).toBe("");
      expect(t.calls.length).toBe(0);
    });
  }
});

describe("(e) empty week and errors are calm", () => {
  it("an empty week says so", async () => {
    setReportTransport(makeStubTransport({ overview: { ok: true, homes: [] } }));
    await render();
    expect(q('[data-testid="report-empty"]').textContent).toContain("No homes to show");
  });
  for (const [fail, text] of [["refused", "You do not have access to this."], ["missing", "Not available yet."], ["throw", "could not be loaded"], ["malformed", "Not available yet."]]) {
    it(`overview ${fail}: a message, no crash`, async () => {
      setReportTransport(makeStubTransport({ fail }));
      await render();
      expect(q('[data-testid="report-error"]').textContent).toContain(text);
      expect(q('[data-testid="leadership-report"]')).not.toBeNull();
    });
  }
  it("an error loading one scorecard's answers stays inside that card", async () => {
    setReportTransport(makeStubTransport({ overview: variantOverview(), gets: {} }));
    await render();
    await click(q('[data-testid="toggle-resident"]'));
    expect(q('[data-testid="detail-error"]').textContent).toContain("You do not have access to this.");
    expect(host.querySelectorAll('[data-testid^="home-"]').length).toBe(4);
  });
});
