// The Transportation Payouts "Paid" tab: what the screen shows for each result of
// public.transport_payout_history().
//
//   * one row per payout, newest first, with date / payee / paid-from company / total / status
//   * open a row to see its rides (date, resident, cost company, amount)
//   * voided payouts are greyed out and still show their rides
//   * a payout with no saved ride list says "ride list not recorded"
//   * if the history cannot load: a red warning with Retry, never an empty list
//
// The real component is rendered with renderToString (this repo's vitest runs in `node`
// with no DOM). The React Query cache is seeded under the component's own key.
import { describe, it, expect, beforeAll, vi } from "vitest";
import React from "react";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));

let renderToString;
let QueryClient;
let QueryClientProvider;
let Paid;
let KEY;

beforeAll(async () => {
  const win = {
    location: { href: "http://localhost/transportation-payouts", search: "", pathname: "/transportation-payouts" },
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  win.self = win; win.top = win;
  globalThis.window = win;
  ({ renderToString } = await import("react-dom/server"));
  ({ QueryClient, QueryClientProvider } = await import("@tanstack/react-query"));
  const mod = await import("@/components/transportation/TransportPaidPayouts");
  Paid = mod.default;
  KEY = mod.PAID_PAYOUTS_QUERY_KEY;
});

const LLC_NAMES = { "LLC-0004": "Diana Garcia (Sole Proprietor), dba Golden Legacy Senior Care", "LLC-0012": "Vita Bella Elderly Care LLC", "LLC-0003": "Golden Heritage Senior Care LLC", "LLC-0007": "Legacy Senior Care LLC" };
const llcName = (id) => LLC_NAMES[id] || id || "";

// Newest first, as the database returns them.
const PAYOUTS = [
  { payout_id: "p-timoci", pay_date: "2026-11-18", status: "recorded", payee_name: "Timoci Nakalevu", paying_llc_id: "LLC-0004", paying_llc_name: "Diana Garcia (Sole Proprietor)",
    method: "ach", reference: "ACH-77", net_amount: 455, ride_list_recorded: true, ride_count: 7, rides: [
      { ride_id: "r1", appointment_date: "2026-10-19", resident_name: "Rita Williams", cost_llc_id: "LLC-0012", cost_llc_name: "Vita Bella Elderly Care LLC", amount: 65 },
      { ride_id: "r2", appointment_date: "2026-10-19", resident_name: "Parker Fairholt", cost_llc_id: "LLC-0003", cost_llc_name: "Golden Heritage Senior Care LLC", amount: 65 },
      { ride_id: "r3", appointment_date: "2026-10-27", resident_name: "Mae Chase", cost_llc_id: "LLC-0007", cost_llc_name: "Legacy Senior Care LLC", amount: 65 },
    ] },
  { payout_id: "p-lux-void", pay_date: "2026-11-11", status: "voided", payee_name: "Lux Mobility Inc", paying_llc_id: "LLC-0003", paying_llc_name: "Golden Heritage Senior Care LLC",
    method: "ach", reference: "NOREF-8d0cde7a", net_amount: 200, ride_list_recorded: true, ride_count: 2, rides: [
      { ride_id: "r4", appointment_date: "2026-11-11", resident_name: "Casey Oakhurst", cost_llc_id: "LLC-0003", cost_llc_name: "Golden Heritage Senior Care LLC", amount: 140 },
      { ride_id: "r5", appointment_date: "2026-11-11", resident_name: "Bea Ford", cost_llc_id: "LLC-0003", cost_llc_name: "Golden Heritage Senior Care LLC", amount: 60 },
    ] },
  { payout_id: "p-old", pay_date: "2026-08-31", status: "recorded", payee_name: "Gina Walker", paying_llc_id: "LLC-0007", paying_llc_name: "Legacy Senior Care LLC",
    method: "check", reference: null, net_amount: 100, ride_list_recorded: false, ride_count: 0, rides: [] },
];

function renderWith(seed, props = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  seed(client);
  return renderToString(React.createElement(QueryClientProvider, { client }, React.createElement(Paid, { llcName, ...props }))).replace(/<!-- -->/g, "");
}
const seeded = (payload) => (client) => client.setQueryData(KEY, payload);
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("Paid tab", () => {
  it("one row per payout, newest first, with date, payee, paid-from company, total and status", () => {
    const html = renderWith(seeded({ live: true, payouts: PAYOUTS }));
    const t = text(html);
    expect(html).toContain('data-testid="paid-list"');
    expect((html.match(/data-status=/g) || []).length).toBe(3);
    // order
    expect(t.indexOf("Timoci Nakalevu")).toBeGreaterThan(-1);
    expect(t.indexOf("Timoci Nakalevu")).toBeLessThan(t.indexOf("Lux Mobility Inc"));
    expect(t.indexOf("Lux Mobility Inc")).toBeLessThan(t.indexOf("Gina Walker"));
    // payee + paid-from company (by name, never a bare LLC code) + total
    expect(t).toContain("Nov 18, 2026");
    expect(t).toContain("from Diana Garcia (Sole Proprietor), dba Golden Legacy Senior Care");
    expect(t).toContain("$455.00");
    expect(t).toContain("7 rides");
    expect(t).not.toMatch(/LLC-00\d\d/);
    // status badges
    expect(t).toContain("Recorded");
    expect(t).toContain("Voided");
  });

  it("voided payouts are greyed out", () => {
    const html = renderWith(seeded({ live: true, payouts: PAYOUTS }));
    const voided = html.match(/<div class="[^"]*" data-status="voided">/)[0];
    expect(voided).toMatch(/text-muted-foreground/);
    expect(voided).toMatch(/bg-muted/);
    const recorded = html.match(/<div class="[^"]*" data-status="recorded">/)[0];
    expect(recorded).not.toMatch(/bg-muted/);
    expect(html).toMatch(/line-through[^>]*>\$200\.00/);
  });

  it("a payout with no saved ride list says 'ride list not recorded' (collapsed and open)", () => {
    const collapsed = text(renderWith(seeded({ live: true, payouts: PAYOUTS })));
    expect(collapsed).toContain("ride list not recorded");
    const open = renderWith(seeded({ live: true, payouts: PAYOUTS }), { defaultExpanded: ["p-old"] });
    expect(open).toContain('data-testid="paid-rides"');
    expect(text(open)).toMatch(/ride list not recorded[^]*ride list not recorded/);
  });

  it("rows start closed; opening one shows its rides: date, resident, cost company, amount", () => {
    expect(renderWith(seeded({ live: true, payouts: PAYOUTS }))).not.toContain('data-testid="paid-rides"');
    const t = text(renderWith(seeded({ live: true, payouts: PAYOUTS }), { defaultExpanded: ["p-timoci"] }));
    expect(t).toContain("Oct 19, 2026");
    expect(t).toContain("Rita Williams");
    expect(t).toContain("booked to Vita Bella Elderly Care LLC");
    expect(t).toContain("Parker Fairholt");
    expect(t).toContain("booked to Golden Heritage Senior Care LLC");
    expect(t).toContain("booked to Legacy Senior Care LLC");
    expect(t).toContain("$65.00");
    expect(t).toContain("Oct 27, 2026");
  });

  it("a voided payout, opened, still shows the rides it covered, with a plain note", () => {
    const t = text(renderWith(seeded({ live: true, payouts: PAYOUTS }), { defaultExpanded: ["p-lux-void"] }));
    expect(t).toContain("This payout was voided");
    expect(t).toContain("Casey Oakhurst");
    expect(t).toContain("Bea Ford");
    expect(t).toContain("$140.00");
    expect(t).toContain("$60.00");
  });

  it("the history cannot load: a red warning with Retry, and NOT an empty list", () => {
    const html = renderWith((client) => {
      client.getQueryCache().build(client, { queryKey: KEY }).setState({ status: "error", error: new Error("permission denied for function transport_payout_history"), fetchStatus: "idle", data: undefined });
    });
    expect(html).toContain('data-testid="paid-error"');
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain("Could not load the paid transportation payouts.");
    expect(text(html)).toContain("permission denied for function transport_payout_history");
    expect(html).toContain("Retry");
    expect(html).not.toContain("paid-empty");
    expect(html).not.toContain("paid-list");
  });

  it("no payouts at all: a plain empty message", () => {
    const html = renderWith(seeded({ live: true, payouts: [] }));
    expect(html).toContain('data-testid="paid-empty"');
    expect(text(html)).toContain("No transportation payouts have been recorded yet.");
  });

  it("the database function does not exist yet: a plain note, not an alarm", () => {
    const html = renderWith(seeded({ live: false, payouts: [] }));
    expect(html).toContain('data-testid="paid-not-live"');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("paid-empty");
  });
});
