// The Cash Not Deposited report must render nothing, and fetch nothing, for a
// seat outside the exec tier — and must render the revamped layout for one in
// it. Layout already shows "Access Denied" before the page mounts; this pins
// the page's own second line of defence.
//
// Runs under the `node` environment (no jsdom) via renderToString, like
// RecordPaymentDialog.render.test.jsx. useQuery is replaced so the test can see
// every query's options and hand the page fixed rows; useAuth is replaced so
// the functional role is whatever the case says.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";

vi.hoisted(() => {
  const win = {
    location: { href: "http://localhost/", search: "", pathname: "/" },
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    atob: globalThis.atob,
    btoa: globalThis.btoa,
  };
  win.self = win;
  win.top = win;
  globalThis.window = win;
  globalThis.document = { addEventListener() {}, removeEventListener() {}, querySelector: () => null, createElement: () => ({ style: {} }) };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
});

const state = vi.hoisted(() => ({ role: null, queries: [], fetchCalls: 0 }));

vi.mock("@/lib/app-params", () => ({
  appParams: { appId: "test", token: null, functionsVersion: null, appBaseUrl: "" },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: state.role }) }));
vi.mock("@/lib/paginatedFetch", () => ({
  listAll: () => { state.fetchCalls++; return Promise.resolve([]); },
  filterAll: () => { state.fetchCalls++; return Promise.resolve([]); },
}));
vi.mock("@/api/base44Client", () => {
  const entity = { list: () => { state.fetchCalls++; return Promise.resolve([]); } };
  return { base44: { entities: new Proxy({}, { get: () => entity }) } };
});

const FIXTURE = {
  "cash-not-deposited-payments": [
    { id: "p1", payment_date: "2026-03-01", llc_id: "LLC-1", facility_id: "f1", resident_id: "r1",
      amount: 200, cash_taken_by: "Mark LaBella", cash_disposition: "owner_draw", reference_number: "1001" },
  ],
  "cash-not-deposited-pni": [
    { id: "t1", transaction_date: "2026-03-02", txn_type: "deposit", llc_id: "LLC-1", amount: 150,
      cash_taken_by: "Placed in envelope for MJ to pickup later", cash_disposition: "1099" },
  ],
  "cash-not-deposited-allocations": [
    { payment_id: "p1", recipient_name: "Mark LaBella", amount: 100 },
    { payment_id: "p1", recipient_name: "Javier Castro", amount: 100 },
  ],
};

vi.mock("@tanstack/react-query", async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    useQuery: (opts) => {
      state.queries.push(opts);
      // Honour `enabled` the way React Query does: a disabled query never runs
      // its queryFn and has no data.
      if (opts.enabled === false) return { data: undefined, isLoading: false };
      return { data: FIXTURE[opts.queryKey[0]] ?? [], isLoading: false };
    },
  };
});

const { default: CashNotDepositedReport } = await import("@/pages/CashNotDepositedReport");

// The page defaults its date range to the current year, and the fixture rows are
// dated in 2026, so pin the clock inside 2026 or this fails every January.
beforeEach(() => {
  state.queries = []; state.fetchCalls = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
});
afterEach(() => { vi.useRealTimers(); });

const BLOCKED = ["office_manager", "accounting_manager", "resident_services_coordinator",
  "compliance_manager", "placement_agent", "home_director", "caregiver", "it_department", null];

describe("blocked seats", () => {
  for (const role of BLOCKED) {
    it(`${String(role)}: renders nothing and every query is disabled`, () => {
      state.role = role;
      const html = renderToString(<CashNotDepositedReport />);
      expect(html).toBe("");
      expect(state.queries.length).toBeGreaterThan(0);
      for (const q of state.queries) expect(q.enabled, q.queryKey.join(":")).toBe(false);
      expect(state.fetchCalls).toBe(0);
    });
  }
});

describe("exec seats", () => {
  for (const role of ["executive_director", "app_manager"]) {
    it(`${role}: renders the revamped report`, () => {
      state.role = role;
      const html = renderToString(<CashNotDepositedReport />);
      for (const q of state.queries) expect(q.enabled, q.queryKey.join(":")).toBe(true);

      expect(html).toContain("Payments and PNI deposits cashed and kept. They settled the invoice or posted to the resident&#x27;s PNI balance but never hit the bank. Excluded from deposit matching.");
      // Kept: the two headline cards, Cash Taken By, Allocated To (filter + column).
      expect(html).toContain("Total cash not deposited");
      expect(html).toContain("Entries<!-- --> (1 PNI)");
      expect(html).toContain("$350.00");
      expect(html).toContain("Cash Taken By");
      expect(html).toContain("Allocated to");
      expect(html).toContain("Allocated To");
      expect(html).toContain("Javier Castro $100.00 · Mark LaBella $100.00");
      // Removed: Owner Draw / 1099 cards, Disposition filter + column, Payout class filter.
      for (const gone of ["Owner Draw", ">1099<", "Disposition", "dispositions", "Payout class", "Staff payouts", "Cash allocations"]) {
        expect(html, gone).not.toContain(gone);
      }
    });
  }
});
