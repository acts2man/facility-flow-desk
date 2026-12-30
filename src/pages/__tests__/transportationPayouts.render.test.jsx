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
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: "executive_director" }) }));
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

function renderWith(payInfo, rides = RIDES) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  client.setQueryData(["transport-payout-rides"], rides);
  client.setQueryData(["transport-drivers"], [{ id: "d-timoci", display_name: "Timoci Nakalevu (Jim)", is_write_in: false }]);
  client.setQueryData(["payments-llcs"], LLCS);
  client.setQueryData(["transport-payee-names", TIMOCI_VENDOR], { [TIMOCI_VENDOR]: "Timoci Nakalevu" });
  // The page asks for the lookup keyed by the drivers on screen, so key it the same way.
  const key = ["transport-driver-pay-info", [...new Set(rides.map((r) => r.vendor_id).filter(Boolean))].sort().join(",")];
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
      client.setQueryData(["transport-payout-rides"], RIDES);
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

describe("Transportation Payouts: Due now shows ONLY rides still owed", () => {
  const OK = { live: true, staffByVendor: { [TIMOCI_VENDOR]: TIMOCI_STAFF }, overrides: [{ id: TIMOCI_STAFF, payout_llc_override: "LLC-0004" }] };
  const GINA = "v-gina";
  const ride = (id, date, extra = {}) => ({
    id, appointment_date: date, llc_id: "LLC-0003", resident_id: "r9", driver_id: "d-gina", vendor_id: GINA,
    who_pays: "llc", payout_status: "unpaid", ride_total: 100, appointment_category: "medical", status: "scheduled", ...extra,
  });
  const plain = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("a paid ride is not shown, and a company with only paid rides has no card (no '$200.00 paid' with nothing left to pay)", () => {
    const html = renderWith(OK, [
      ...RIDES,
      ride("paid-1", "2026-10-05", { payout_status: "paid", ride_total: 200 }),                       // Golden Heritage: only paid rides
      { ...RIDES[0], id: "paid-2", payout_status: "paid", ride_total: 65, appointment_date: "2026-10-06" }, // a paid Timoci ride
    ]);
    const t = plain(html);
    expect(t).not.toMatch(/\$[\d,.]+ paid/);
    expect(t).not.toContain("Golden Heritage Senior Care LLC unpaid");
    expect(html).not.toContain("Paid</span>");
    // the owed rides are all still there, as one group: $455.00, 7 rows, one button
    expect([...html.matchAll(/<b>\$([\d,.]+) unpaid<\/b>/g)].map((m) => m[1])).toEqual(["455.00"]);
    expect([...html.matchAll(/>Unpaid<\/div>|>Unpaid<\//g)].length).toBe(7);
    expect(recordButtons(html)).toHaveLength(1);
    // the header total is unchanged
    expect(t).toContain("$455.00 to pay");
  });

  it("a driver with nothing owed is hidden even when another driver in the same company is owed", () => {
    const html = renderWith(OK, [
      ride("g1", "2026-11-10", { payout_status: "paid" }),
      ride("g2", "2026-11-11", { payout_status: "paid" }),
      ...RIDES,
    ]);
    const t = plain(html);
    expect(t).not.toContain("Gina Walker");
    expect(t).toContain("Timoci Nakalevu (Jim)");
  });

  it("everything paid: no cards at all, just 'No transportation payouts are due right now.'", () => {
    const html = renderWith(OK, RIDES.map((r) => ({ ...r, payout_status: "paid" })));
    const t = plain(html);
    expect(t).toContain("No transportation payouts are due right now.");
    expect(t).not.toContain("to pay");
    expect(t).not.toMatch(/\$[\d,.]+ (paid|unpaid)/);
    expect(recordButtons(html)).toHaveLength(0);
  });

  it("an owed ride of any age still shows, and a ride dated later stays in its gray 'dated later' line", () => {
    const html = renderWith(OK, [
      { ...RIDES[0], id: "ancient", appointment_date: "2025-03-04", ride_total: 65 },
      ...RIDES,
      { ...RIDES[0], id: "tomorrow", appointment_date: "2026-11-18", ride_total: 65 },
    ]);
    const t = plain(html);
    expect(t).toContain("Mar 4");                  // the 2025 ride is listed
    expect(t).toContain("$520.00 to pay");          // 8 owed rides x $65
    expect(t).toMatch(/1 ride \(\$65\.00\) is dated later and appear here the day they happen/);
    expect(recordButtons(html)).toHaveLength(1);
  });

  it("the paying-company override note still shows with only owed rides loaded", () => {
    const t = plain(renderWith(OK));
    expect(t).toContain("is always paid by");
    expect(t).toContain("Diana Garcia (Sole Proprietor)");
  });
});
