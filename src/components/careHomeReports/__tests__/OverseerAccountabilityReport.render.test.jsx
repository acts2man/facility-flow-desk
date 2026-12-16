// Overseer accountability: what the screen shows for each answer of the report call.
// The real component is rendered with renderToString (this repo's vitest runs in `node`); the React Query cache is seeded
// under the component's own query key, so the markup is what a user would get.
import { describe, it, expect, beforeAll, vi } from "vitest";
import React from "react";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() } }));
vi.mock("@/lib/reportExporters", () => ({ exportCSV: vi.fn(), exportXLSX: vi.fn(), exportPDF: vi.fn() }));

let renderToString, QueryClient, QueryClientProvider, Report, lib, dateLA;

beforeAll(async () => {
  const win = {
    location: { href: "http://localhost/care-home-reports", search: "", pathname: "/care-home-reports" },
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  win.self = win; win.top = win;
  globalThis.window = win;
  ({ renderToString } = await import("react-dom/server"));
  ({ QueryClient, QueryClientProvider } = await import("@tanstack/react-query"));
  ({ default: Report } = await import("@/components/careHomeReports/OverseerAccountabilityReport"));
  lib = await import("@/lib/overseerAccountability");
  dateLA = await import("@/lib/dateLA");
});

function renderWith(seed, props = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  const week = lib.recentWeeks(dateLA.todayLA())[0].value;
  seed(client, lib.overseerAccountabilityQueryKey(week));
  return renderToString(React.createElement(QueryClientProvider, { client }, React.createElement(Report, { week, ...props }))).replace(/<!-- -->/g, "");
}

const R = (o) => ({ overseer_id: "o1", overseer_name: "Ana Alvarez", section: "walkthroughs", state: "none", note: "x", home_number: null, home_name: null,
  item: null, item_date: null, days: null, bucket: null, outcome: null, reason: null, detail: null, ref_id: null, ...o });

const ROWS = [
  R({ section: "walkthroughs", state: "rows", home_number: "12", home_name: "Twelve Oaks", item: "Weekly walkthrough", item_date: "2026-12-01", days: 6,
      outcome: "Draft not submitted", reason: "Not recorded", detail: "Started Dec 1; arrival recorded", ref_id: "w1", note: null }),
  R({ section: "visits", state: "not_tracked", note: "The guided visit is not switched on yet, so arrival, departure and over-time are not collected." }),
  R({ section: "tasks", state: "rows", home_number: "7", home_name: "Seven Pines", item: "Fire drill log", item_date: "2026-12-02", days: 9,
      bucket: "8-14 days late (second week)", outcome: "Done late", detail: "Due Dec 2", ref_id: "t1", note: null }),
  R({ section: "extensions", state: "not_tracked", note: "Extension requests are not live." }),
  R({ overseer_id: "o2", overseer_name: "Ben Brooks", section: "walkthroughs", state: "none", note: "No unfinished walkthrough draft is past its due date." }),
  R({ overseer_id: "o2", overseer_name: "Ben Brooks", section: "visits", state: "not_tracked", note: "The guided visit is not switched on yet." }),
  R({ overseer_id: "o2", overseer_name: "Ben Brooks", section: "tasks", state: "none", note: "No task due this week was late or left undone." }),
  R({ overseer_id: "o2", overseer_name: "Ben Brooks", section: "extensions", state: "not_tracked", note: "Extension requests are not live." }),
];

describe("Overseer accountability screen states", () => {
  it("ROWS: one block per overseer, four sections each", () => {
    const html = renderWith((c, k) => c.setQueryData(k, ROWS));
    expect((html.match(/data-testid="overseer-block"/g) || []).length).toBe(2);
    expect((html.match(/data-testid="section-/g) || []).length).toBe(8);
    for (const label of ["Walkthroughs started but not finished", "Visits needing review", "Tasks not done on time", "Extensions"]) {
      expect((html.match(new RegExp(label, "g")) || []).length, label).toBeGreaterThanOrEqual(2);
    }
    expect(html).toContain("Ana Alvarez");
    expect(html).toContain("Ben Brooks");
    expect(html).toContain("6 days past due");
    expect(html).toContain("9 days late");
    expect(html).toContain("8-14 days late (second week)");
    expect(html).toContain("Not recorded");
  });
  it("NOT TRACKED: says 'Not tracked yet' and why - never a 0 that reads as good news", () => {
    const html = renderWith((c, k) => c.setQueryData(k, ROWS));
    expect(html).toContain("Not tracked yet - The guided visit is not switched on yet, so arrival, departure and over-time are not collected");
    expect(html).toContain("Not tracked yet - Extension requests are not live");
    expect((html.match(/data-testid="not-tracked"/g) || []).length).toBe(4);
    // a not-tracked section has no table and no "nothing found" wording: look at each section's own chunk of markup
    const chunks = html.split('data-testid="section-').slice(1).filter((c) => c.includes('data-state="not_tracked"'));
    expect(chunks.length).toBe(4);
    for (const c of chunks) {
      expect(c).not.toContain("<table");
      expect(c).not.toContain("Nothing found");
      expect(c).not.toMatch(/\b0 to review\b/);
    }
    expect((html.match(/<table/g) || []).length).toBe(2);   // only the two sections that have rows
  });
  it("a tracked section with nothing says 'Nothing found - ...'", () => {
    const html = renderWith((c, k) => c.setQueryData(k, ROWS));
    expect(html).toContain("Nothing found - No task due this week was late or left undone.");
  });
  it("ERROR: only the red message - no blocks, no empty note", () => {
    const html = renderWith((client, key) => {
      client.getQueryCache().build(client, { queryKey: key }).setState({
        status: "error", fetchStatus: "idle", error: new Error("permission denied for function overseer_accountability_report"), data: undefined,
      });
    });
    expect(html).toContain('data-testid="overseer-accountability-error"');
    expect(html).toContain("permission denied for function overseer_accountability_report");
    expect(html).not.toContain("overseer-block");
    expect(html).not.toContain("No active Administrator Overseer");
  });
  it("NO OVERSEERS (call succeeded, zero rows): says so, never a block", () => {
    const html = renderWith((c, k) => c.setQueryData(k, []));
    expect(html).toContain("No active Administrator Overseer was found");
    expect(html).not.toContain("overseer-block");
  });
  it("the test login is not something the screen can add: it prints exactly what the function returned", () => {
    const html = renderWith((c, k) => c.setQueryData(k, ROWS));
    expect(html).not.toContain("Test Overseer");
    expect(html).not.toContain("9951dc70");
  });
  it("HOME picked: only that home's items, and the screen says which home and week", () => {
    const html = renderWith((c, k) => c.setQueryData(k, ROWS), { homeNumber: "12", homeLabel: "#12 Twelve Oaks" });
    expect(html).toContain("Twelve Oaks");
    expect(html).not.toContain("Seven Pines");
    expect(html).toContain("#12 Twelve Oaks only");
    expect(html).toContain("No items at this home this week.");
    expect(html).toContain("Not tracked yet - The guided visit is not switched on yet");   // a gap stays a gap
  });
  it("ALL HOMES: says so", () => {
    expect(renderWith((c, k) => c.setQueryData(k, ROWS))).toContain("All Homes");
  });
});
