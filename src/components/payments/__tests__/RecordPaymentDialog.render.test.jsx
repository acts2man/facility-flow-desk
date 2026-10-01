// ─────────────────────────────────────────────────────────────────────────────
// RecordPaymentDialog must RENDER. That is the whole test.
//
// ── THE DEFECT (docs/PAYMENTS_TDZ_CRASH.md) ────────────────────────────────
// Production, for two weeks: opening the record-payment dialog from Payments
// threw
//
//     ReferenceError: Cannot access 'Ce' before initialization
//
// ...'Ce' being the minified `grossNum`. The component body read grossNum on
// line 474 (the check-verification key) and again on line 496/500 (the
// duplicate-check memo and its dependency array), but `const grossNum` sat on
// line 506 — a temporal dead zone entered on EVERY render, before any JSX. The
// error boundary swallowed the page and the owner recorded payments by hand in
// SQL instead.
//
// A second, independent crash sat in the same file: `useRef` was called at two
// sites but never imported (only React's default export was), so
// PayoutRunEntryPayment died with "useRef is not defined".
//
// Neither is catchable by a pure unit test of the helpers — every helper this
// dialog uses was, and still is, green. Only rendering the component finds it.
//
// ── WHY renderToString ──────────────────────────────────────────────────────
// This repo's vitest environment is `node` with no jsdom and no
// @testing-library. It does not need one: both defects throw while the
// component BODY evaluates, before a single element is returned, so a
// server render reaches them. That keeps the guard dependency-free at the cost
// of not asserting anything about the markup — which is fine, because the
// markup was never the problem.
//
// The DOM globals below are the minimum the import graph touches at module
// scope (src/lib/utils.js reads window.self/window.top). They are deliberately
// tiny: this is a smoke test for "does the body evaluate", not a DOM harness.
import { describe, it, expect, beforeAll } from "vitest";
import React from "react";

let renderToString;
let QueryClient;
let QueryClientProvider;
let RecordPaymentDialog;

beforeAll(async () => {
  const win = {
    location: { href: "http://localhost/", search: "", pathname: "/" },
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  win.self = win;
  win.top = win;
  globalThis.window = win;
  globalThis.document = {
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
    addEventListener() {},
    removeEventListener() {},
    documentElement: { style: {} },
    body: { appendChild() {}, removeChild() {} },
  };

  ({ renderToString } = await import("react-dom/server"));
  ({ QueryClient, QueryClientProvider } = await import("@tanstack/react-query"));
  ({ default: RecordPaymentDialog } = await import("@/components/payments/RecordPaymentDialog"));
});

/** Render the dialog with `props`, returning nothing and throwing what it throws. */
function render(props) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  renderToString(
    React.createElement(
      QueryClientProvider,
      { client: queryClient },
      React.createElement(RecordPaymentDialog, { onClose() {}, onRecorded() {}, ...props }),
    ),
  );
}

describe("RecordPaymentDialog renders without a temporal-dead-zone throw", () => {
  it("LEDGER MODE — opened from an outstanding row", () => {
    expect(() =>
      render({
        row: {
          staff_id: "staff-1",
          staff_name: "Test Worker",
          llc_id: "LLC-0001",
          period_start: "2026-09-01",
          period_end: "2026-09-14",
          gross_due: 960,
        },
      }),
    ).not.toThrow();
  });

  it("LEDGER MODE — opened for a worker with no row (staff profile)", () => {
    expect(() =>
      render({ staffId: "staff-1", staffName: "Test Worker" }),
    ).not.toThrow();
  });

  it("PAYOUT RUN MODE — one entry on a run", () => {
    expect(() =>
      render({
        payoutRun: {
          id: "run-1",
          batch_id: "batch-1",
          period_start: "2026-09-01",
          period_end: "2026-09-14",
        },
        entry: {
          staff_id: "staff-1",
          staff_name: "Test Worker",
          llc_id: "LLC-0001",
          net_disbursement: 960,
          bank_account_id: "bank-1",
        },
        openDays: [],
      }),
    ).not.toThrow();
  });
});
