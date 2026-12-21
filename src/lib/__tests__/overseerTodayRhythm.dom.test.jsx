// @vitest-environment jsdom
// FALLBACK PROOF. The Tuesday / Wednesday section is an addition above the plain list of the overseer's homes. In every one of these
// states the plain list MUST still be drawn and the screen must never be blank:
//   switch off | switch missing | rules call failed | ranking refused | ranking threw | ranking malformed | ranking still loading |
//   no walkthrough submitted yet (the ranking answers "all needed")
// and when the switch is on and the ranking is good, the section shows the database's order untouched.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ rules: null, ranking: null, rankingCalls: 0, today: null, day: "2026-12-22" }));
vi.mock("@/lib/dateLA", async (orig) => ({ ...(await orig()), todayLA: () => state.day }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { ok: true, is_overseer: true, portal_open: true, practice_access: false, homes: [] } }) }));
vi.mock("@/hooks/useOverseerRules", () => ({ useOverseerRules: () => ({ rules: state.rules }) }));
vi.mock("@/lib/overseerPortalApi", () => ({
  overseerToday: async () => state.today,
  overseerTuesdayRanking: () => { state.rankingCalls += 1; return typeof state.ranking === "function" ? state.ranking() : Promise.resolve(state.ranking); },
}));
vi.mock("@/components/overseer/WalkthroughForm", () => ({ default: () => <div data-testid="walkthrough-form" /> }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: "home_overseer", user: { first_name: "T" } }) }));

import MobileOverseerToday from "@/components/mobile/overseer/MobileOverseerToday";
import OverseerToday from "@/components/overseer/OverseerToday";

const HOMES = [
  { facility_id: "f-4", name: "Elm", home_number: 4, walkthrough: { status: "submitted" }, open_tasks: 1, overdue_tasks: 0 },
  { facility_id: "f-3", name: "Birch", home_number: 3, walkthrough: { status: "submitted" }, open_tasks: 0, overdue_tasks: 0 },
  { facility_id: "f-9", name: "Fir", home_number: 9, walkthrough: { status: "none" }, open_tasks: 2, overdue_tasks: 1 },
];
const TODAY = { ok: true, homes: HOMES, tasks: [] };
const home = (id, n, extra = {}) => ({ facility_id: id, home_number: n, name: n === 4 ? "Elm" : n === 3 ? "Birch" : "Fir", rank: null, health_safety: 0, licensing_compliance: 0, other: 0, ...extra });
const RANKED = {
  ok: true, tuesday: { needed: [home("f-9", 9)], priority: [home("f-4", 4, { rank: 1, health_safety: 3 }), home("f-3", 3, { rank: 2, health_safety: 3 })], mar_checks: true }, wednesday: [],
};
const ON = { "page_open.today_rhythm": "true" };
const OFF = { "page_open.today_rhythm": "false" };

let root, host;
async function render(el) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><MemoryRouter>{el}</MemoryRouter></QueryClientProvider>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
beforeEach(() => { state.rules = ON; state.ranking = RANKED; state.rankingCalls = 0; state.today = TODAY; state.day = "2026-12-22"; /* a Tuesday */ });
afterEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null; });

const q = (sel) => host.querySelector(sel);
const qa = (sel) => Array.from(host.querySelectorAll(sel));
const plainList = () => qa('[data-testid="overseer-home-card"]').map((c) => c.querySelector("h2").textContent);
const PLAIN = ["#4 Elm", "#3 Birch", "#9 Fir"];

describe("phone Today: the plain list is always there", () => {
  const cases = [
    ["switch false", () => { state.rules = OFF; }],
    ["switch missing", () => { state.rules = {}; }],
    ["rules call failed (null)", () => { state.rules = null; }],
    ["ranking refused", () => { state.ranking = { ok: false, error: "You do not have access to this." }; }],
    ["ranking throws", () => { state.ranking = () => Promise.reject(new Error("boom")); }],
    ["ranking malformed", () => { state.ranking = { ok: true, tuesday: "x" }; }],
    ["ranking empty answer", () => { state.ranking = null; }],
    ["ranking still loading (never answers)", () => { state.ranking = () => new Promise(() => {}); }],
  ];
  for (const [name, setup] of cases) {
    it(`${name}: no section, plain list unchanged, never blank`, async () => {
      setup();
      await render(<MobileOverseerToday />);
      expect(q('[data-testid="today-rhythm"]')).toBeNull();
      expect(plainList()).toEqual(PLAIN);
      expect(host.textContent.trim().length).toBeGreaterThan(0);
    });
  }

  it("switch false: the ranking is never even requested", async () => {
    state.rules = OFF;
    await render(<MobileOverseerToday />);
    expect(state.rankingCalls).toBe(0);
  });

  it("no walkthrough yet for any home: they are all 'needed', shown first, and the plain list is still there", async () => {
    state.ranking = { ok: true, tuesday: { needed: [home("f-4", 4), home("f-3", 3), home("f-9", 9)], priority: [], mar_checks: true }, wednesday: [] };
    await render(<MobileOverseerToday />);
    expect(q('[data-testid="rhythm-needed"]')).not.toBeNull();
    expect(q('[data-testid="rhythm-needed"]').textContent).toContain("Walkthrough still needed - do this first");
    expect(qa('[data-testid="rhythm-needed"] [data-testid="rhythm-home"]')).toHaveLength(3);
    expect(q('[data-testid="rhythm-priority"]')).toBeNull();
    expect(plainList()).toEqual(PLAIN);
  });

  it("switch on and ranking good: Tuesday shows needed first, then MAR, then the DB's priority order; plain list still drawn", async () => {
    await render(<MobileOverseerToday />);
    const sec = q('[data-testid="today-rhythm"]');
    expect(sec).not.toBeNull();
    const text = sec.textContent;
    expect(text.indexOf("Walkthrough still needed")).toBeLessThan(text.indexOf("MAR checks"));
    expect(text.indexOf("MAR checks")).toBeLessThan(text.indexOf("#4 Elm"));
    expect(text.indexOf("#4 Elm")).toBeLessThan(text.indexOf("#3 Birch")); // DB order kept even though 3 < 4
    expect(text).toContain("Health & safety 3");
    expect(text).toContain("No homes on Wednesday.");
    expect(plainList()).toEqual(PLAIN);
    expect(state.rankingCalls).toBe(1);
  });

  it("has no control that could reorder the list", async () => {
    await render(<MobileOverseerToday />);
    const sec = q('[data-testid="today-rhythm"]');
    expect(sec.querySelectorAll("button, input, select, [draggable], [role='button']")).toHaveLength(0);
  });

  it("every row in the section is at least 48px tall", async () => {
    await render(<MobileOverseerToday />);
    const rows = qa('[data-testid="rhythm-home"]');
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.className).toMatch(/min-h-\[(4[8-9]|[5-9]\d)px\]/);
  });

  it("links go to the care home page", async () => {
    await render(<MobileOverseerToday />);
    const hrefs = qa('[data-testid="rhythm-home"]').map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/care-home?facility_id=f-4");
  });
});

describe("which day it is (Pacific)", () => {
  it("Monday: 'Today - Monday' comes first with the walkthroughs due today, and Tuesday does not repeat them", async () => {
    state.day = "2026-12-21";
    await render(<MobileOverseerToday />);
    const mon = q('[data-testid="rhythm-monday"]');
    expect(mon).not.toBeNull();
    expect(mon.textContent).toContain("Today - Monday");
    expect(mon.textContent).toContain("Walkthroughs are due today");
    expect(qa('[data-testid="rhythm-monday"] [data-testid="rhythm-home"]').map((a) => a.textContent)).toEqual(["#9 Fir"]);
    expect(qa('[data-testid="rhythm-needed"]')).toHaveLength(1);
    const text = q('[data-testid="today-rhythm"]').textContent;
    expect(text.indexOf("Today - Monday")).toBeLessThan(text.indexOf("Tuesday"));
    expect(text).not.toContain("Walkthrough still needed - do this first");
    expect(text).not.toContain("Today - Tuesday");
    expect(plainList()).toEqual(PLAIN);
  });
  it("Monday with every walkthrough in: says so, no needed list", async () => {
    state.day = "2026-12-21";
    state.ranking = { ...RANKED, tuesday: { ...RANKED.tuesday, needed: [] } };
    await render(<MobileOverseerToday />);
    expect(q('[data-testid="rhythm-monday-done"]').textContent).toBe("All walkthroughs are in. Nice work.");
    expect(q('[data-testid="rhythm-needed"]')).toBeNull();
  });
  it("Tuesday: no Monday block, Tuesday heading says Today", async () => {
    await render(<MobileOverseerToday />);
    expect(q('[data-testid="rhythm-monday"]')).toBeNull();
    expect(host.textContent).toContain("Today - Tuesday");
  });
  it("Wednesday: Wednesday heading says Today", async () => {
    state.day = "2026-12-23";
    await render(<MobileOverseerToday />);
    expect(host.textContent).toContain("Today - Wednesday");
    expect(host.textContent).not.toContain("Today - Tuesday");
  });
  it("Thursday: plain Tuesday / Wednesday headings as before", async () => {
    state.day = "2026-12-24";
    await render(<MobileOverseerToday />);
    expect(host.textContent).not.toContain("Today - ");
    expect(q('[data-testid="rhythm-needed"]').textContent).toContain("Walkthrough still needed - do this first");
  });
});

describe("desktop Today", () => {
  it("all-homes view: section shown when on, plain list still there", async () => {
    await render(<OverseerToday facilityId={null} isPractice={false} />);
    expect(q('[data-testid="today-rhythm"]')).not.toBeNull();
    expect(host.textContent).toContain("Fir");
    expect(state.rankingCalls).toBe(1);
  });
  it("a single home, or the practice home: no ranking request and no section", async () => {
    await render(<OverseerToday facilityId="f-4" isPractice={false} />);
    expect(q('[data-testid="today-rhythm"]')).toBeNull();
    expect(state.rankingCalls).toBe(0);
    if (root) act(() => root.unmount()); host.remove();
    await render(<OverseerToday facilityId={null} isPractice />);
    expect(q('[data-testid="today-rhythm"]')).toBeNull();
    expect(state.rankingCalls).toBe(0);
  });
  it("ranking error: plain list still shown", async () => {
    state.ranking = { ok: false, error: "x" };
    await render(<OverseerToday facilityId={null} isPractice={false} />);
    expect(q('[data-testid="today-rhythm"]')).toBeNull();
    expect(host.textContent).toContain("Fir");
    expect(host.textContent).toContain("Elm");
  });
});
