// Former Residents: what the screen shows for each result of the report call.
//
// Owner rule (2026-10-23): when the call FAILS, show only the red error. Never
// also "0 residents" or "No former residents match these filters." — those
// would tell the placement team nobody qualifies when the truth is the report
// did not load. The empty box shows only when the call succeeds with no rows.
//
// The real component is rendered with renderToString (this repo's vitest runs
// in `node` with no DOM, see RecordPaymentDialog.render.test.jsx). The React
// Query cache is seeded with each outcome under the component's own query
// key, so the markup is what a user would get for that outcome.
import { describe, it, expect, beforeAll, vi } from "vitest";
import React from "react";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() } }));
// The exporters (jspdf) are not under test here and need browser globals at import.
vi.mock("@/lib/reportExporters", () => ({ exportCSV: vi.fn(), exportXLSX: vi.fn(), exportPDF: vi.fn() }));

let renderToString;
let QueryClient;
let QueryClientProvider;
let FormerResidentsReport;
let lib;

beforeAll(async () => {
  const win = {
    location: { href: "http://localhost/agent-metrics", search: "", pathname: "/agent-metrics" },
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  win.self = win;
  win.top = win;
  globalThis.window = win;
  ({ renderToString } = await import("react-dom/server"));
  ({ QueryClient, QueryClientProvider } = await import("@tanstack/react-query"));
  ({ default: FormerResidentsReport } = await import("@/components/placementReports/FormerResidentsReport"));
  lib = await import("@/lib/placementReports");
});

const DEFAULT_ARGS = { p_include_deceased: false, p_all_time: false, p_from: null, p_to: null };

function renderWith(seed) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  seed(client, lib.formerResidentsQueryKey(DEFAULT_ARGS));
  // React's server render separates adjacent text with <!-- -->; drop it so text reads as on screen.
  return renderToString(
    React.createElement(QueryClientProvider, { client }, React.createElement(FormerResidentsReport)),
  ).replace(/<!-- -->/g, "");
}

const ROW = {
  resident_id: "r1", first_name: "Ann", last_name: "Sample", resident_status: "discharged",
  home_name: "#5 Sample Home", llc_name: "Sample LLC", discharge_date: "2026-10-01", discharge_type: "family",
  discharge_reason: "Moved closer to her son", is_deceased: false, days_since_discharge: 22, notes: [],
  responsible_party_name: null, responsible_party_relationship: null, responsible_party_phone: null, responsible_party_email: null,
};

describe("Former Residents screen states", () => {
  it("the default range uses the key the test seeds", () => {
    expect(lib.formerResidentsRpcArgs({ mode: "last60", includeDeceased: false })).toEqual(DEFAULT_ARGS);
  });

  it("ERROR: only the red message — no count, no empty box, no table", () => {
    const html = renderWith((client, key) => {
      client.getQueryCache().build(client, { queryKey: key }).setState({
        status: "error",
        fetchStatus: "idle",
        error: new Error("permission denied for function placement_report_former_residents"),
        data: undefined,
      });
    });
    expect(html).toContain('data-testid="former-residents-error"');
    expect(html).toContain("Could not load the report: permission denied for function placement_report_former_residents");
    expect(html).not.toContain("former-residents-count");
    expect(html).not.toContain("0 residents");
    expect(html).not.toContain("No former residents match these filters.");
    expect(html).not.toContain("<table");
  });

  it("ZERO ROWS (call succeeded): count 0 and the empty box, no error", () => {
    const html = renderWith((client, key) => client.setQueryData(key, []));
    expect(html).toContain("0 residents");
    expect(html).toContain("No former residents match these filters.");
    expect(html).not.toContain("former-residents-error");
    expect(html).not.toContain("Could not load the report");
  });

  it("ROWS: count and table, no empty box, no error", () => {
    const html = renderWith((client, key) => client.setQueryData(key, [ROW]));
    expect(html).toContain("1 resident");
    expect(html).toContain("Ann Sample");
    expect(html).toContain("No contact on file");
    expect(html).not.toContain("No former residents match these filters.");
    expect(html).not.toContain("former-residents-error");
  });
});

describe("formerResidentsView", () => {
  const v = (o) => lib.formerResidentsView({ customIncomplete: false, isLoading: false, error: null, rows: [], ...o });
  it("an error wins over everything but an incomplete custom range", () => {
    expect(v({ error: new Error("x") })).toBe("error");
    expect(v({ error: new Error("x"), rows: [ROW] })).toBe("error");
    expect(v({ error: new Error("x"), isLoading: true })).toBe("error");
    expect(v({ error: new Error("x"), customIncomplete: true })).toBe("incomplete");
  });
  it("empty only after a successful call with zero rows", () => {
    expect(v({ isLoading: true })).toBe("loading");
    expect(v({ rows: [] })).toBe("empty");
    expect(v({ rows: undefined })).toBe("empty");
    expect(v({ rows: [ROW] })).toBe("rows");
  });
});
