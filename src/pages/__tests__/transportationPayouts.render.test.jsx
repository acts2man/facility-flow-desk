// Transportation Payouts: what the screen shows for each result of the drivers'
// paying-company lookup (public.transport_driver_pay_info).
//
//   * lookup FAILED   -> a red warning with Retry, and Record Payment is OFF. It must
//                        never quietly fall back to the old grouping.
//   * lookup OK       -> Timoci's rides sit under his paying company (LLC-0004), each
//                        ride from another company says "booked to <company>", and the
//                        override sentence shows under the driver.
//   * function absent -> (migration not live) a plain note, grouped as before.
//
// The real page is rendered with renderToString (this repo's vitest runs in `node`
// with no DOM). The React Query cache is seeded under the page's own query keys, so
// the markup is what a user would get for that outcome.
import { describe, it, expect, beforeAll, vi } from "vitest";
import React from "react";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));
vi.mock("@/api/base44Client", () => ({ base44: { entities: {} }, default: { entities: {} } }));
vi.mock("@/components/PayrollAccessGuard", () => ({ default: ({ children }) => children }));
vi.mock("@/lib/dateLA", async (orig) => ({ ...(await orig()), todayLA: () => "2026-11-17" }));

let renderToString;
let QueryClient;
let QueryClientProvider;
let Page;

beforeAll(async () => {
  const win = {
    location: { href: "http://localhost/transportation-payouts", search: "", pathname: "/transportation-payouts" },
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  win.self = win;
  win.top = win;
  globalThis.window = win;
  ({ renderToString } = await import("react-dom/server"));
  ({ QueryClient, QueryClientProvider } = await import("@tanstack/react-query"));
  ({ default: Page } = await import("@/pages/TransportationPayouts"));
});

const TIMOCI_VENDOR = "4ded9758-50bf-4f97-92c6-5f08db832830";
const TIMOCI_STAFF = "0147606c-37a5-46af-bb50-d0ba141e449b";
// Timoci's seven real unpaid rides (2026-11-17): three homes' companies, $65 each = $455.
const RIDES = [
  ["2026-10-19", "LLC-0012", "r1"], ["2026-10-19", "LLC-0003", "r2"], ["2026-10-23", "LLC-0012", "r3"],
  ["2026-10-27", "LLC-0012", "r3"], ["2026-10-27", "LLC-0007", "r4"], ["2026-10-28", "LLC-0007", "r5"],
  ["2026-11-02", "LLC-0012", "r3"],
].map(([appointment_date, llc_id, resident_id], i) => ({
  id: `ride-${i + 1}`, appointment_date, llc_id, resident_id, driver_id: "d-timoci", vendor_id: TIMOCI_VENDOR,
  who_pays: "llc", payout_status: "unpaid", ride_total: 65, appointment_category: "medical", status: "scheduled",
}));
const LLCS = [
  { llc_id: "LLC-0003", name: "Golden Heritage Senior Care LLC", dba_name: null },
  { llc_id: "LLC-0004", name: "Diana Garcia (Sole Proprietor)", dba_name: "Golden Legacy Senior Care" },
  { llc_id: "LLC-0007", name: "Legacy Senior Care LLC", dba_name: null },
  { llc_id: "LLC-0012", name: "Vita Bella Elderly Care LLC", dba_name: null },
];
const PAID_SINCE = "2026-07-01"; // today 2026-11-17 minus four months, first of the month (the page's own rule)

function renderWith(payInfo) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  client.setQueryData(["transport-payout-rides", PAID_SINCE], RIDES);
  client.setQueryData(["transport-drivers"], [{ id: "d-timoci", display_name: "Timoci Nakalevu (Jim)", is_write_in: false }]);
  client.setQueryData(["payments-llcs"], LLCS);
  client.setQueryData(["transport-payee-names", TIMOCI_VENDOR], { [TIMOCI_VENDOR]: "Timoci Nakalevu" });
  const key = ["transport-driver-pay-info", TIMOCI_VENDOR];
  if (payInfo instanceof Error) {
    client.getQueryCache().build(client, { queryKey: key }).setState({ status: "error", error: payInfo, fetchStatus: "idle", data: undefined });
  } else {
    client.setQueryData(key, payInfo);
  }
  return renderToString(React.createElement(QueryClientProvider, { client }, React.createElement(Page))).replace(/<!-- -->/g, "");
}

// Every <button ...>Record Payment</button> in the markup, with its attributes.
const recordButtons = (html) => [...html.matchAll(/<button([^>]*)>Record Payment<\/button>/g)].map((m) => m[1]);
// The real HTML attribute (disabled=""), not Tailwind's "disabled:opacity-50" class text.
const isDisabled = (attrs) => /(^|\s)disabled(=|\s|$)/.test(attrs);

describe("Transportation Payouts: the paying-company lookup result", () => {
  it("lookup FAILED: a visible warning with Retry, and Record Payment is off", () => {
    const html = renderWith(new Error("permission denied for table vendor"));
    expect(html).toContain("Could not load the drivers&#x27; paying-company settings.");
    expect(html).toContain("permission denied for table vendor");
    expect(html).toContain("Retry");
    expect(html).toContain('role="alert"');
    const buttons = recordButtons(html);
    expect(buttons.length).toBeGreaterThan(0);
    for (const attrs of buttons) expect(isDisabled(attrs)).toBe(true);
    expect(html).not.toContain("pay-info-not-live");
  });

  it("lookup OK: Timoci sits under Diana Garcia (LLC-0004), with the override sentence and 'booked to' per ride", () => {
    const html = renderWith({
      live: true,
      staffByVendor: { [TIMOCI_VENDOR]: TIMOCI_STAFF },
      overrides: [{ id: TIMOCI_STAFF, payout_llc_override: "LLC-0004" }],
    });
    expect(html).not.toContain("pay-info-error");
    expect(html).not.toContain("pay-info-not-live");
    // grouped under the paying company, and none of the ride companies is a heading of its own
    expect(html).toMatch(/Golden Legacy Senior Care|Diana Garcia/);
    expect(html).toContain("is always paid by");
    expect(html).toContain("booked to");
    // all seven rides, $455, in ONE group with ONE Record Payment (no pay-period split, no pay-on dates)
    expect([...html.matchAll(/<b>\$([\d,.]+) unpaid<\/b>/g)].map((m) => m[1])).toEqual(["455.00"]);
    expect(recordButtons(html)).toHaveLength(1);
    expect(html).not.toMatch(/pay on/i);
    // every Record Payment button is on (lookup loaded)
    for (const attrs of recordButtons(html)) expect(isDisabled(attrs)).toBe(false);
  });

  it("function not in the database yet: a plain note, grouped by each ride's own company, buttons on", () => {
    const html = renderWith({ live: false, staffByVendor: {}, overrides: [] });
    expect(html).toContain("not turned on in the database yet");
    expect(html).not.toContain("is always paid by");
    expect(html).not.toContain('role="alert" data-testid="pay-info-error"');
    for (const attrs of recordButtons(html)) expect(isDisabled(attrs)).toBe(false);
  });
});

describe("Transportation Payouts: the Due now / Paid tabs", () => {
  const PAID = { live: true, payouts: [
    { payout_id: "p1", pay_date: "2026-11-11", status: "recorded", payee_name: "Lux Mobility Inc", paying_llc_id: "LLC-0003", paying_llc_name: "Golden Heritage Senior Care LLC",
      method: "ach", reference: "R1", net_amount: 200, ride_list_recorded: true, ride_count: 2, rides: [] },
  ] };
  const withPaid = (search) => {
    const prev = globalThis.window.location.search;
    globalThis.window.location.search = search;
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
      client.setQueryData(["transport-payout-rides", PAID_SINCE], RIDES);
      client.setQueryData(["transport-drivers"], [{ id: "d-timoci", display_name: "Timoci Nakalevu (Jim)", is_write_in: false }]);
      client.setQueryData(["payments-llcs"], LLCS);
      client.setQueryData(["transport-paid-payouts"], PAID);
      client.setQueryData(["transport-driver-pay-info", TIMOCI_VENDOR], { live: true, staffByVendor: {}, overrides: [] });
      return renderToString(React.createElement(QueryClientProvider, { client }, React.createElement(Page))).replace(/<!-- -->/g, "");
    } finally { globalThis.window.location.search = prev; }
  };

  it("has a 'Due now' tab and a 'Paid' tab, opens on Due now, and does not load the Paid list until it is opened", () => {
    const html = withPaid("");
    expect(html).toMatch(/role="tab"[^>]*>Due now</);
    expect(html).toMatch(/role="tab"[^>]*>Paid</);
    expect(html).toMatch(/aria-selected="true"[^>]*data-state="active"[^>]*>Due now</);
    expect(html).toContain("Record Payment");
    expect(html).not.toContain('data-testid="paid-list"');
  });

  it("?tab=paid opens the Paid tab: the history shows and the due list does not", () => {
    const html = withPaid("?tab=paid");
    expect(html).toMatch(/aria-selected="true"[^>]*data-state="active"[^>]*>Paid</);
    expect(html).toContain('data-testid="paid-list"');
    expect(html.replace(/<[^>]+>/g, " ")).toContain("Lux Mobility Inc");
    expect(html).not.toContain("Record Payment");
  });
});
