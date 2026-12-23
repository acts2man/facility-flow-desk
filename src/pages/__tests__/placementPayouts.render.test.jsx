// Placement Payouts page: what a payout user sees for the data the overview RPC
// returns. Rendered with renderToString (this repo's vitest runs in `node`, no
// DOM); the React Query cache is seeded under the page's own key, so the markup is
// what the page produces for that data. The numbers mirror the rolled-back proof.
import { describe, it, expect, beforeAll, vi } from "vitest";
import React from "react";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));
vi.mock("@/components/PayrollAccessGuard", () => ({ default: ({ children }) => children }));

let renderToString, QueryClient, QueryClientProvider, StaticRouter, Page;

beforeAll(async () => {
  const win = {
    location: { href: "http://localhost/placement-payouts", search: "", pathname: "/placement-payouts" },
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  win.self = win; win.top = win;
  globalThis.window = win;
  ({ renderToString } = await import("react-dom/server"));
  ({ QueryClient, QueryClientProvider } = await import("@tanstack/react-query"));
  ({ StaticRouter } = await import("react-router-dom/server"));
  ({ default: Page } = await import("@/pages/PlacementPayouts"));
});

const pair = (each) => [{ payee: "Jose Aranda", amount: each }, { payee: "Mike Her", amount: each }];
const OVERVIEW = {
  today: "2026-11-17", hold_days: 8, cutoff: "2026-11-01",
  payouts: [
    { id: "p-held", lead_id: "l-held", resident_id: "r-held", resident_name: "Held Person", status: "active", phase: "held",
      move_in_date: "2026-11-14", ready_date: "2026-11-22", days_until_ready: 5, amount_rule: "no_outside_fee", total_amount: 500,
      source: "Self", using_agent: false, outside_company: null, lines: pair(250) },
    { id: "p-ready", lead_id: "l-ready", resident_id: "r-ready", resident_name: "Ready Person", status: "active", phase: "ready",
      move_in_date: "2026-11-05", ready_date: "2026-11-13", days_until_ready: -4, amount_rule: "outside_fee", total_amount: 300,
      source: "Pearl's Placements", using_agent: true, outside_company: "Pearl's Placements", lines: pair(150) },
    { id: "p-review", lead_id: "l-review", resident_id: "r-review", resident_name: "Quinn Marlow", status: "needs_review", phase: "ready",
      move_in_date: "2026-11-03", ready_date: "2026-11-11", amount_rule: "needs_review", total_amount: null,
      source: null, using_agent: false, outside_company: null, lines: [] },
    { id: "p-cancel", lead_id: "l-cancel", resident_id: "r-cancel", resident_name: "Left Early", status: "cancel_review", phase: "held",
      move_in_date: "2026-11-11", ready_date: "2026-11-19", amount_rule: "no_outside_fee", total_amount: 500,
      flag_reason: "left_before_day_8", flag_leave_date: "2026-11-15", leave_date_missing: false,
      source: "Self", lines: pair(250) },
    { id: "p-nodate", lead_id: "l-nodate", resident_id: "r-nodate", resident_name: "No Date Typed", status: "cancel_review", phase: "ready",
      move_in_date: "2026-11-05", ready_date: "2026-11-13", amount_rule: "no_outside_fee", total_amount: 500,
      flag_reason: "left_date_missing", flag_leave_date: null, leave_date_missing: true, resident_status: "discharged",
      source: "Self", lines: pair(250) },
  ],
  company_items: [
    { id: "c1", payout_id: "p-ready", resident_name: "Ready Person", company_name: "Pearl's Placements", state: "needs_terms", amount: null,
      lead_fee_type: "per_contract", lead_fee_amount: null, days_in_state: 4, payout_status: "active" },
    { id: "c2", payout_id: "x", resident_name: "Other Person", company_name: "Acme Referrals", state: "ready_to_pay", amount: 450,
      lead_fee_type: "other", lead_fee_amount: 450, days_in_state: 1, payout_status: "active" },
    { id: "c4", payout_id: "z", resident_name: "Conflict Person", company_name: "Pearl's Placements", state: "needs_terms", amount: 1200,
      lead_fee_type: "other", lead_fee_amount: 1200, terms_basis: "fixed", terms_amount: 475, terms_conflict: true, days_in_state: 0, payout_status: "active" },
    { id: "c3", payout_id: "y", resident_name: "Third Person", company_name: "APFM", state: "paid", amount: 300, paid_on: "2026-11-16",
      lead_fee_type: "other", lead_fee_amount: 300, days_in_state: 0, payout_status: "active" },
  ],
  fee_items: [
    { id: "f1", payout_id: "p-held", resident_name: "Held Person", facility_name: "#30 Main Home", home_number: "30", facility_type: "main",
      payer_llc_id: "LLC-0009", payee_llc_id: "LLC-0014", payer_llc_name: "Loving Legacy Senior Care LLC", payee_llc_name: "Sacramento Senior Placement LLC",
      state: "owed", rate_total: 6500, fee_amount: 3250, days_in_state: 2,
      breakdown: [{ profile_id: "bp1", payer_name: "ASC", rate_type: "monthly", rate_amount: 6500, is_primary: true }] },
    { id: "f2", payout_id: "p-ready", resident_name: "Ready Person", facility_name: "#90 Bed Lease Home", home_number: "90", facility_type: "bed_lease",
      payer_llc_id: null, payee_llc_id: null, state: "needs_terms", rate_total: null, fee_amount: null, days_in_state: 6 },
    { id: "f3", payout_id: "p-review", resident_name: "Quinn Marlow", facility_name: "#30 Main Home", home_number: "30", facility_type: "main",
      payer_llc_id: "LLC-0009", payee_llc_id: "LLC-0014", state: "waiting_for_rate", state_reason: "no_active_profile", rate_total: null, fee_amount: null, days_in_state: 8 },
    { id: "f6", payout_id: "p-setup", resident_name: "Setup Pending Person", facility_name: "#30 Main Home", home_number: "30", facility_type: "main",
      payer_llc_id: "LLC-0009", payee_llc_id: "LLC-0014", state: "waiting_for_rate", state_reason: "profile_setup_incomplete", rate_total: null, fee_amount: null, days_in_state: 1 },
    { id: "f4", payout_id: "p-dup", resident_name: "Same Payer Twice", facility_name: "#30 Main Home", home_number: "30", facility_type: "main",
      payer_llc_id: "LLC-0009", payee_llc_id: "LLC-0014", state: "needs_review", state_reason: "duplicate_payer_type", rate_total: null, fee_amount: null, days_in_state: 1,
      breakdown: [{ profile_id: "d1", payer_name: "ASC", rate_type: "monthly", rate_amount: 6500 }, { profile_id: "d2", payer_name: "ASC (dup)", rate_type: "monthly", rate_amount: 6500 }] },
    { id: "f5", payout_id: "p-paid", resident_name: "Paid Fee Person", facility_name: "#30 Main Home", home_number: "30", facility_type: "main",
      payer_llc_id: "LLC-0009", payee_llc_id: "LLC-0014", state: "paid", rate_total: 5000, fee_amount: 2500, paid_on: "2026-11-16", days_in_state: 1 },
  ],
  fee_waiting_for_home: [{ payout_id: "p-nohome", resident_name: "No Home Yet", move_in_date: "2026-11-16" }],
  company_terms: [{ company_name: "Pearl's Placements", amount_basis: "fixed", default_amount: 475, terms_note: "flat per placement", due_note: "net 15", contact: null }],
  placed_without_resident_or_move_in: { all: 5, since_cutoff: 2, leads: [{ lead_id: "l-x", lead_name: "Lead Without Resident", why: "no resident" }] },
};

function render(data, error) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  const key = ["placement-payouts-overview"];
  if (error) client.getQueryCache().build(client, { queryKey: key }).setState({ status: "error", error, fetchStatus: "idle", data: undefined });
  else client.setQueryData(key, data);
  return renderToString(
    React.createElement(StaticRouter, { location: "/placement-payouts" },
      React.createElement(QueryClientProvider, { client }, React.createElement(Page))),
  ).replace(/<!-- -->/g, "");
}
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("Placement Payouts page", () => {
  let html, t;
  beforeAll(() => { html = render(OVERVIEW); t = text(html); });

  it("sections are in the decided order: Mike & Jose, Cancelled, Outside companies, Placement fees", () => {
    const at = (id) => html.indexOf(`data-testid="${id}"`);
    expect(at("section-mike-jose")).toBeGreaterThan(-1);
    expect(at("section-mike-jose")).toBeLessThan(at("section-cancelled"));
    expect(at("section-cancelled")).toBeLessThan(at("section-companies"));
    expect(at("section-companies")).toBeLessThan(at("section-fees"));
    expect(t).toContain("Cancelled - needs your confirmation");
  });

  it("Held / Ready / Paid tiles carry counts and totals; Paid is zero when no payment is recorded", () => {
    const tile = (id) => text(html.slice(html.indexOf(`data-testid="${id}"`), html.indexOf(`data-testid="${id}"`) + 700));
    expect(tile("tile-held")).toContain("1 · $500.00");
    expect(tile("tile-held")).toContain("Jose Aranda $250.00");
    expect(tile("tile-held")).toContain("Mike Her $250.00");
    expect(tile("tile-ready")).toContain("1 · $300.00");
    expect(tile("tile-ready")).toContain("Mike Her $150.00");
    expect(tile("tile-paid")).toContain("0 · $0.00");
    expect(tile("tile-paid")).toContain("Recorded payments (live, not voided)");
  });

  it("each record shows the lead's snapshotted source, the rule and its pair of lines", () => {
    expect(t).toContain("Held Person");
    expect(t).toContain("No outside company · source Self-generated");
    expect(t).toContain("Outside company: Pearl's Placements · source Pearl's Placements");
    expect(t).toContain("Jose Aranda $150.00");
    expect(t).toContain("ready 11/22".replace("11/22", "Nov 22"));
    expect(t).toContain("(5 days)");
  });

  it("the read-only count line is there, with the since-Nov-1 figure", () => {
    expect(t).toContain("Placed leads with no resident or no move-in date: 5 (2 placed since Nov 1)");
    expect(html).toContain('href="/leads/l-x"');
  });

  it("Needs review: no amount, why, a lead-card link and 'Recheck from lead card'", () => {
    const block = html.slice(html.indexOf('data-testid="group-needs-review"'), html.indexOf('data-testid="section-cancelled"'));
    const bt = text(block);
    expect(bt).toContain("Quinn Marlow");
    expect(bt).toContain("Source is blank");
    expect(bt).toContain("Recheck from lead card");
    expect(bt).toContain("Open lead card");
    expect(block).toContain('href="/leads/l-review"');
    expect(bt).not.toMatch(/\$\d/);
  });

  it("Cancelled section: real early leave, missing discharge date, Confirm cancelled and Restore", () => {
    const block = html.slice(html.indexOf('data-testid="section-cancelled"'), html.indexOf('data-testid="section-companies"'));
    const bt = text(block);
    expect(bt).toContain("Left Early");
    expect(bt).toContain("Left before the ready date");
    expect(bt).toContain("left Nov 15, ready date was Nov 19");
    expect(bt).toContain("No Date Typed");
    expect(bt).toContain("Left, but no discharge date is entered");
    expect(bt).toContain("no discharge date is entered, so it cannot be paid yet");
    expect(bt).toContain("Enter the discharge date on the resident");
    expect(bt).toContain("Confirm cancelled");
    expect(bt).toContain("Restore");
    expect(bt).not.toContain("date missing: today is used");
  });

  it("outside company: a lead amount that differs from saved terms shows the conflict note and keeps the lead amount", () => {
    const block = html.slice(html.indexOf('data-testid="section-companies"'), html.indexOf('data-testid="section-fees"'));
    expect((block.match(/data-testid="terms-conflict"/g) || []).length).toBe(1);
    const bt = text(block);
    expect(bt).toContain("Lead says $1,200.00, saved terms say $475.00");
    expect(bt).toContain("Neither was changed; set the amount yourself.");
  });

  it("fee reasons, and Re-price only on Owed fees", () => {
    const block = html.slice(html.indexOf('data-testid="section-fees"'));
    const rows = block.split('data-testid="fee-row"').slice(1);
    const rowFor = (name) => rows.find((r) => r.includes(name)) || "";
    expect(text(rowFor("Setup Pending Person"))).toContain("a counted billing profile is not set up yet (billing setup not complete)");
    expect(text(rowFor("Same Payer Twice"))).toContain("two counted billing profiles share the same payer type. No amount is guessed.");
    expect(text(rowFor("Same Payer Twice"))).toContain("Profile breakdown (2)");
    expect(rowFor("Held Person")).toContain("Re-price from active profiles");
    expect(rowFor("Paid Fee Person")).not.toContain("Re-price from active profiles");
    expect(rowFor("Setup Pending Person")).not.toContain("Re-price from active profiles");
    expect(rowFor("Same Payer Twice")).not.toContain("Re-price from active profiles");
    expect((block.match(/Re-price from active profiles/g) || []).length).toBe(1);
  });

  it("outside companies: states, aging, the ask prompt only for 'as per agreement', saved terms, manual-paid wording", () => {
    const block = html.slice(html.indexOf('data-testid="section-companies"'), html.indexOf('data-testid="section-fees"'));
    const bt = text(block);
    expect(bt).toContain("Needs terms");
    expect(bt).toContain("4 days in this state");
    expect((block.match(/data-testid="terms-prompt"/g) || []).length).toBe(1);
    expect(bt).toContain("Ask the company how much we owe and when; please send the invoice.");
    expect(bt).toContain("Saved terms: $475.00 each");
    expect(bt).toContain("Ready to pay");
    expect(bt).toContain("Mark paid outside the CRM");
    expect(bt).toContain("paid outside the CRM, no payment record");
    expect(bt).toContain("Paid Nov 16");
    expect(bt).toContain("Move to Requested");
  });

  it("placement fees: in-house shows the amount, direction and breakdown; bed lease shows no amount and no direction", () => {
    const block = html.slice(html.indexOf('data-testid="section-fees"'));
    const bt = text(block);
    expect(bt).toContain("Loving Legacy Senior Care LLC owes Sacramento Senior Placement LLC");
    expect(bt).toContain("$3,250.00");
    expect(bt).toContain("Combined monthly rate $6,500.00 × 50%");
    expect(bt).toContain("Profile breakdown (1)");
    expect(bt).toContain("Owed");
    expect(bt).toContain("Waiting for rate");
    expect(bt).toContain("Waiting for an active billing profile.");
    expect(bt).toContain("terms still to be worked out. No amount, and no direction (who owes whom), is assumed.");
    expect(bt).toContain("No Home Yet · waiting for a home assignment");
    const rows = block.split('data-testid="fee-row"').slice(1);
    const bed = text(rows.find((r) => r.includes("Bed Lease")) || "");
    expect(bed).toContain("no amount");
    expect(bed).not.toContain("Sacramento Senior Placement LLC");
    expect(bed).not.toContain("Loving Legacy");
  });

  it("without the payments block (migration not applied yet) the page renders and offers no Pay button; Mike / Jose have no manual Paid button", () => {
    expect(t).not.toContain("Record Payment");
    const top = text(html.slice(html.indexOf('data-testid="section-mike-jose"'), html.indexOf('data-testid="section-cancelled"')));
    expect(top).not.toMatch(/Mark paid/);
    expect(html).not.toContain('data-testid="line-pay-btn"');
    expect(t).toContain("A Ready line is paid with its Pay button, one placement at a time");
  });

  it("phone width: rows wrap instead of overflowing", () => {
    expect(html).toContain("flex-wrap");
    expect(html).toContain("min-w-[12rem]");
    expect(html).toContain("grid-cols-1 sm:grid-cols-3");
  });
});

describe("Placement Payouts page: other states", () => {
  it("empty data: plain empty messages, still the count line", () => {
    const t = text(render({ ...OVERVIEW, payouts: [], company_items: [], fee_items: [], fee_waiting_for_home: [] }));
    expect(t).toContain("No placement payouts yet.");
    expect(t).toContain("No outside-company rows.");
    expect(t).toContain("No placement fees.");
    expect(t).toContain("Nothing is waiting.");
    expect(t).toContain("Placed leads with no resident or no move-in date: 5");
  });

  it("a failed load says so out loud, with Retry", () => {
    const html = render(null, Object.assign(new Error("boom"), { missing: false }));
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain("Could not load placement payouts.");
    expect(text(html)).toContain("boom");
    expect(text(html)).toContain("Retry");
  });

  it("function not in the database yet: a plain note", () => {
    const html = render(null, Object.assign(new Error("Could not find the function"), { missing: true }));
    expect(text(html)).toContain("Placement payouts are not turned on in the database yet.");
  });
});


// ── Phase B: Pay buttons, paid state, the cancelled-row lock ───────────────────
const PAY_INFO = {
  pay_llc: "LLC-0014",
  lines: [
    { payout_id: "p-ready", line_id: "line-jose", payee: "Jose Aranda", amount: 150, mechanism: "contractor", check_register_id: null, contractor_payment_id: null, blocker: null, payment: null },
    { payout_id: "p-ready", line_id: "line-mike", payee: "Mike Her", amount: 150, mechanism: "owner_draw", check_register_id: "chk-1", contractor_payment_id: null, blocker: "Already paid: a payment is recorded for this line.",
      payment: { check_number: "9001", pay_date: "2026-11-18", method: "check", status: "outstanding", llc_id: "LLC-0014", bank_last_four: "2327" } },
    { payout_id: "p-held", line_id: "held-jose", payee: "Jose Aranda", amount: 250, mechanism: "contractor", check_register_id: null, contractor_payment_id: null, blocker: "Not ready yet: payable from Nov 22, 2026 (8 days after move-in).", payment: null },
    { payout_id: "p-held", line_id: "held-mike", payee: "Mike Her", amount: 250, mechanism: "owner_draw", check_register_id: null, contractor_payment_id: null, blocker: "Not ready yet: payable from Nov 22, 2026 (8 days after move-in).", payment: null },
  ],
  company_items: [
    { payout_id: "p-ready", item_id: "c1", company_name: "Pearl's Placements", amount: null, state: "needs_terms", vendor_id: null, vendor_name: null, check_register_id: null, contractor_payment_id: null, blocker: "Move this row to Ready to pay first.", payment: null },
    { payout_id: "x", item_id: "c2", company_name: "Acme Referrals", amount: 450, state: "ready_to_pay", vendor_id: "v-acme", vendor_name: "Acme Referrals Inc", home: { facility_id: "f1", label: "#12 Willow Home", name: "Willow Home", llc_id: "LLC-0009", llc_name: "Loving Legacy Senior Care LLC" }, check_register_id: null, contractor_payment_id: null, blocker: null, payment: null },
    { payout_id: "w", item_id: "c5", company_name: "Linked Co", amount: 300, state: "paid", vendor_id: "v-link", vendor_name: "Linked Co LLC", check_register_id: "chk-5", contractor_payment_id: "cp-5", blocker: "Already paid: a payment is recorded for this row.",
      payment: { check_number: "ACH-77", pay_date: "2026-11-17", method: "ach", status: "outstanding", llc_id: "LLC-0014", bank_last_four: "2327" } },
  ],
  payout_has_payment: ["p-cancel"],
};
const OVERVIEW_B = {
  ...OVERVIEW,
  company_items: [...OVERVIEW.company_items, { id: "c5", payout_id: "w", resident_name: "Linked Person", company_name: "Linked Co", state: "paid", amount: 300, paid_on: "2026-11-17",
    lead_fee_type: "other", lead_fee_amount: 300, days_in_state: 0, payout_status: "active" }],
  payments: PAY_INFO,
};

describe("Placement Payouts page: Phase B payments", () => {
  let html;
  beforeAll(() => { html = render(OVERVIEW_B); });

  it("a Ready line with no blocker gets a Pay button; a Held line gets none (and no blocker text)", () => {
    const ready = html.slice(html.indexOf('data-testid="group-ready"'), html.indexOf('data-testid="group-held"'));
    const held = html.slice(html.indexOf('data-testid="group-held"'), html.indexOf('data-testid="group-needs-review"'));
    expect((ready.match(/data-testid="line-pay-btn"/g) || []).length).toBe(1);
    expect(held).not.toContain('data-testid="line-pay-btn"');
    expect(held).not.toContain('data-testid="line-blocker"');
  });
  it("the Pay button needs BOTH the Ready group and an empty blocker (the page does not trust either alone)", () => {
    const withLines = (fix) => ({ ...OVERVIEW_B, payments: { ...PAY_INFO, lines: PAY_INFO.lines.map(fix) } });
    const groups = (h) => ({
      ready: h.slice(h.indexOf('data-testid="group-ready"'), h.indexOf('data-testid="group-held"')),
      held: h.slice(h.indexOf('data-testid="group-held"'), h.indexOf('data-testid="group-needs-review"')),
    });
    // a Ready line the database says is blocked: no button, the reason is shown
    const blocked = groups(render(withLines((l) => (l.line_id === "line-jose" ? { ...l, blocker: "This placement would be flagged: left before the ready date." } : l))));
    expect(blocked.ready).not.toContain('data-testid="line-pay-btn"');
    expect(text(blocked.ready)).toContain("This placement would be flagged");
    // a Held line with a (wrongly) empty blocker still gets no button
    const heldOpen = groups(render(withLines((l) => (l.line_id === "held-jose" ? { ...l, blocker: null } : l))));
    expect(heldOpen.held).not.toContain('data-testid="line-pay-btn"');
  });
  it("a paid Mike line shows the Owner draw badge, the payment summary and a link to the Check Register", () => {
    const ready = html.slice(html.indexOf('data-testid="group-ready"'), html.indexOf('data-testid="group-held"'));
    const rt = text(ready);
    expect(rt).toContain("Owner draw");
    expect(rt).toContain("Paid Check #9001 · Nov 18 · ...2327");
    expect(ready).toContain('href="/check-register"');
  });
  it("the Paid tile adds the live payments (Mike $150 + Linked Co $300 = 2 · $450) and Ready drops the paid line", () => {
    const tile = (id) => text(html.slice(html.indexOf(`data-testid="${id}"`), html.indexOf(`data-testid="${id}"`) + 700));
    expect(tile("tile-paid")).toContain("2 · $450.00");
    expect(tile("tile-paid")).toContain("Mike Her $150.00");
    expect(tile("tile-ready")).toContain("1 · $150.00");
    expect(tile("tile-ready")).toContain("Jose Aranda $150.00");
  });
  it("company rows: the chosen vendor, Pay… only when the database says it is payable, and the no-vendor prompt", () => {
    const block = html.slice(html.indexOf('data-testid="section-companies"'), html.indexOf('data-testid="section-fees"'));
    const rows = block.split('data-testid="company-row"').slice(1);
    const row = (name) => rows.find((r) => r.includes(name)) || "";
    expect(text(row("Acme Referrals"))).toContain("Vendor: Acme Referrals Inc");
    expect(row("Acme Referrals")).toContain('data-testid="company-pay-btn"');
    expect(row("Ready Person")).not.toContain('data-testid="company-pay-btn"');
    expect(text(row("Ready Person"))).toContain("No vendor chosen yet");
    expect((block.match(/data-testid="company-pay-btn"/g) || []).length).toBe(1);
  });
  it("each company row shows the home it belongs to (the company that will pay) or says none was found", () => {
    const block = html.slice(html.indexOf('data-testid="section-companies"'), html.indexOf('data-testid="section-fees"'));
    const rows = block.split('data-testid="company-row"').slice(1);
    const row = (name) => rows.find((r) => r.includes(name)) || "";
    expect(text(row("Acme Referrals"))).toContain("Home: #12 Willow Home · Loving Legacy Senior Care LLC (LLC-0009)");
    expect(text(row("Ready Person"))).toContain("Home: No home found for this resident");
  });
  it("a company row with a recorded payment is read-only: paid summary, Check Register link, no state buttons", () => {
    const block = html.slice(html.indexOf('data-testid="section-companies"'), html.indexOf('data-testid="section-fees"'));
    const row = block.split('data-testid="company-row"').slice(1).find((r) => r.includes("Linked Co")) || "";
    expect(row).toContain('data-testid="company-paid"');
    expect(text(row)).toContain("Paid ACH #ACH-77 · Nov 17 · ...2327");
    expect(text(row)).toContain("To change it, void the payment there.");
    expect(row).toContain('href="/check-register"');
    expect(row).not.toContain("Back to Ready to pay");
    expect(row).not.toContain("Edit amount / note");
    expect(row).not.toContain("Mark paid outside the CRM");
  });
  it("a flagged placement with a recorded payment shows the lock note and disables Confirm / Restore", () => {
    const rows = html.slice(html.indexOf('data-testid="section-cancelled"'), html.indexOf('data-testid="section-companies"')).split('data-testid="cancel-row"').slice(1);
    const first = rows.find((r) => r.includes("Left Early")) || "";
    expect(first).toContain('data-testid="cancel-has-payment"');
    expect(text(first)).toContain("A payment is recorded for this placement. Void it on the Check Register before confirming or restoring.");
    const btn = (label) => (first.match(new RegExp(`<button[^>]*>${label}</button>`)) || [""])[0];
    expect(btn("Confirm cancelled")).toMatch(/\sdisabled=""/);
    expect(btn("Restore")).toMatch(/\sdisabled=""/);
    // the other flagged row (no payment) keeps live buttons
    const second = rows.find((r) => r.includes("No Date Typed")) || "";
    expect((second.match(/<button[^>]*>Restore<\/button>/) || [""])[0]).not.toMatch(/\sdisabled=""/);
  });
  it("the placement fee section is unchanged: still a manual 'paid outside the CRM' marker with Reopen", () => {
    const fees = text(html.slice(html.indexOf('data-testid="section-fees"')));
    expect(fees).toContain("Mark paid outside the CRM");
    expect(fees).toContain("paid outside the CRM, no payment record");
    expect(fees).toContain("Reopen");
  });
});
