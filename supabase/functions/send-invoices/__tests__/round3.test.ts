// Round 3 review findings for send-invoices: unknown Resend outcomes,
// Idempotency-Key rules, and an alert for every row parked for a person.
//
// Real handler on FakeDb. FakeDb does NOT model concurrency, timeouts, kills
// or the real Resend. Resend's idempotency behavior is EMULATED from an
// assumption (see edgeHarness.ts); resend.com docs were not reachable here.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeHarness, invoice, Harness } from "../../_shared/__tests__/helpers/edgeHarness.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

const T0 = new Date("2026-10-28T16:20:00.000Z"); // 09:20 Pacific
let clockMin = 0;
const advance = (min: number) => { clockMin += min; vi.setSystemTime(new Date(T0.getTime() + clockMin * 60 * 1000)); };

let h: Harness;
const inv = () => h.db.tables.accounting_invoice.find((r) => r.id === "inv-1")!;
const alerts = () => h.db.tables.system_alert;
const explicitSend = () => h.callSendInvoices({ invoice_ids: ["inv-1"] });
const reminder = (days = 7) => h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, days_until_due: days });
const neverSent = { delivery_status: "queued", delivered_at: null, resend_id: null, delivery_attempts: 0, last_delivery_attempted_at: null, scheduled_send_at: "2026-10-28T16:00:00.000Z" };
const reply = (status: number, body: string) => () => new Response(body, { status });
const resendErr = (status: number, name: string, message: string) =>
  JSON.stringify({ statusCode: status, name, message });

beforeEach(async () => {
  clockMin = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h = await makeHarness(() => import("../index.ts"), () => import("../../send-collections-reminders/index.ts"));
  h.db.tables.accounting_invoice = [invoice()];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ITEM 1: which Resend replies are 'outcome unknown'", () => {
  const unknownCases: Array<[string, () => Response | "throw"]> = [
    ["502 with an HTML body", reply(502, "<html>Bad gateway</html>")],
    ["504 gateway timeout", reply(504, "<html>Gateway Timeout</html>")],
    ["500 with a readable Resend error", reply(500, resendErr(500, "internal_server_error", "Unexpected error"))],
    ["408 request timeout", reply(408, "timeout")],
    ["4xx with an unreadable body", reply(400, "<html>Bad request</html>")],
    ["aborted / timed-out request", () => "throw"],
    ["409 concurrent_idempotent_requests", reply(409, resendErr(409, "concurrent_idempotent_requests", "Same idempotency key used while original request is still in progress."))],
    ["409 invalid_idempotent_request", reply(409, resendErr(409, "invalid_idempotent_request", "Same idempotency key used with a different request payload."))],
  ];

  for (const [label, r] of unknownCases) {
    it(`${label} -> outcome unknown: manual_delivery_required, one alert, never auto-retried`, async () => {
      Object.assign(inv(), neverSent);
      h.resendReply = r as any;
      const out = await h.sweep();
      expect(out.results[0].status).toBe("outcome_unknown");
      expect(inv().delivery_status).toBe("manual_delivery_required");
      expect(inv().last_delivery_error).toMatch(/outcome unknown/i);
      expect(alerts()).toHaveLength(1);
      expect(alerts()[0].description).toContain("LLC0005-INV-2026-0099");
      h.resendReply = () => null;
      advance(16); await h.sweep();
      advance(60 * 30); await h.sweep();
      expect(h.resendCalls).toHaveLength(1);
      expect(alerts()).toHaveLength(1);
    });
  }

  it("a clear 4xx with a readable Resend error ('Invalid `to` field') is still a definite failure and is retried", async () => {
    Object.assign(inv(), neverSent);
    h.resendReply = (_p, n) => (n === 1 ? new Response(resendErr(422, "validation_error", "Invalid `to` field."), { status: 422 }) : null);
    const first = await h.sweep();
    expect(first.results[0].status).toBe("failed");
    expect(inv().delivery_status).toBe("failed");
    advance(10);
    const second = await h.sweep();
    expect(second.sent).toBe(1);
  });
});

describe("ITEM 2: Idempotency-Key rules", () => {
  it("every Resend request carries an Idempotency-Key", async () => {
    Object.assign(inv(), neverSent);
    await h.sweep();
    expect(h.resendKeys[0]).toBeTruthy();
  });

  it("an automatic retry of a 'failed' row reuses the same key", async () => {
    Object.assign(inv(), neverSent);
    h.resendRejects = (_p, n) => n === 1; // 429 the first time
    await h.sweep(); advance(10); await h.sweep();
    expect(h.resendKeys).toHaveLength(2);
    expect(h.resendKeys[1]).toBe(h.resendKeys[0]);
  });

  it("killed after Resend accepted, before anything was recorded -> the sweep retry reuses the key and no second email is delivered", async () => {
    Object.assign(inv(), neverSent);
    await h.sweep();
    expect(h.delivered).toHaveLength(1);
    // What a run killed right after Resend accepted leaves behind:
    Object.assign(inv(), { delivery_status: "sending", delivered_at: null, resend_id: null, delivery_attempts: 1, last_delivery_attempted_at: "2026-10-28T16:20:00.000Z" });
    h.db.tables.invoice_delivery_log = [];
    advance(16);
    await h.sweep();
    expect(h.resendKeys).toHaveLength(2);
    expect(h.resendKeys[1]).toBe(h.resendKeys[0]);
    expect(h.delivered).toHaveLength(1); // the replay is not a new email
    expect(inv().delivery_status).toBe("sent");
  });

  it("a past-due notice retry reuses its key; a new late fee (new scheduled_send_at) gets a new key", async () => {
    const pastDue = { delivery_status: "queued", pending_past_due_notice: true, scheduled_send_at: "2026-10-28T16:05:00.000Z", delivery_attempts: 0 };
    Object.assign(inv(), pastDue);
    h.resendRejects = (_p, n) => n === 1;
    await h.sweep(); advance(10); await h.sweep();
    expect(h.resendKeys[1]).toBe(h.resendKeys[0]);
    Object.assign(inv(), pastDue, { scheduled_send_at: "2026-11-28T16:05:00.000Z" });
    advance(60 * 24 * 31);
    await h.sweep();
    expect(h.resendKeys[2]).not.toBe(h.resendKeys[0]);
  });

  // Round 5 changed the explicit-send key contract: a FIRST explicit send (no
  // confirm_resend) now gets a STABLE key so a client retry cannot duplicate it,
  // and only a DELIBERATE resend (confirm_resend) gets a fresh per-request key.
  it("two DELIBERATE resends (confirm_resend) get different keys, so a chosen resend is never blocked", async () => {
    Object.assign(inv(), neverSent);
    await h.callSendInvoices({ invoice_ids: ["inv-1"], confirm_resend: true });
    await h.callSendInvoices({ invoice_ids: ["inv-1"], confirm_resend: true });
    expect(h.resendKeys[1]).not.toBe(h.resendKeys[0]);
    expect(h.delivered).toHaveLength(2);
  });

  it("reminder keys: same invoice + rung + Pacific date -> same key; another rung or another Pacific date -> different", async () => {
    await reminder(7);
    await reminder(7);
    await reminder(1);
    advance(60 * 24); // next Pacific day
    await reminder(7);
    const [a, b, c, d] = h.resendKeys;
    expect(b).toBe(a);
    expect(c).not.toBe(a);
    expect(d).not.toBe(a);
    expect(h.delivered).toHaveLength(3); // the same-day repeat is a replay
  });

  it("the reminder date is the PACIFIC date (16:30 PT on Oct 28 = Oct 29 UTC still counts as Oct 28)", async () => {
    vi.setSystemTime(new Date("2026-10-28T23:30:00.000Z")); // 16:30 PT, Oct 28
    await reminder(7);
    vi.setSystemTime(new Date("2026-10-29T00:30:00.000Z")); // 17:30 PT, still Oct 28
    await reminder(7);
    expect(h.resendKeys[1]).toBe(h.resendKeys[0]);
  });

  it("sandbox and real sends use different key namespaces", async () => {
    Object.assign(inv(), neverSent);
    h.db.tables.app_config[0].value = "on";
    await h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, days_until_due: 7 });
    h.db.tables.app_config[0].value = "off";
    await h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, days_until_due: 7 });
    expect(h.resendKeys[0]).toMatch(/^sandbox-/);
    expect(h.resendKeys[1]).toMatch(/^real-/);
  });
});

describe("ITEM 4a: every row parked for a person raises exactly one alert", () => {
  it("5th failed automatic attempt on an ordinary invoice -> manual_delivery_required + one alert (not stranded as 'failed')", async () => {
    Object.assign(inv(), neverSent);
    h.resendRejects = () => true;
    for (let i = 0; i < 8; i++) { await h.sweep(); advance(10); }
    expect(h.resendCalls).toHaveLength(5);
    expect(inv().delivery_status).toBe("manual_delivery_required");
    expect(alerts()).toHaveLength(1);
    const a = alerts()[0];
    expect(a.alert_domain).toBe("billing");
    expect(a.severity).toBe("warning");
    expect(a.notify_roles).toEqual(["accounting_manager"]);
    expect(a.context_key).toBe("invoice_manual_delivery_required_inv-1");
    expect(a.title + a.description).toContain("LLC0005-INV-2026-0099");
  });

  it("a stale 'sending' row already at 5 attempts -> parked + one alert", async () => {
    Object.assign(inv(), neverSent, { delivery_status: "sending", delivery_attempts: 5, last_delivery_attempted_at: "2026-10-28T16:00:00.000Z" });
    await h.sweep(); advance(20); await h.sweep();
    expect(inv().delivery_status).toBe("manual_delivery_required");
    expect(alerts()).toHaveLength(1);
  });

  it("both record writes failed after Resend accepted -> parked + one alert", async () => {
    Object.assign(inv(), neverSent);
    h.db.fail({ table: "invoice_delivery_log", op: "insert", message: "boom log", times: 2 });
    h.db.fail({ table: "accounting_invoice", op: "update", match: (p) => "delivered_at" in p, message: "boom sent" });
    await explicitSend();
    expect(inv().delivery_status).toBe("manual_delivery_required");
    expect(alerts()).toHaveLength(1);
  });

  it("no recipient on a real send -> parked + one alert", async () => {
    Object.assign(inv(), neverSent);
    h.db.tables.billing_profile[0].payer_email = null;
    await h.sweep();
    expect(inv().delivery_status).toBe("manual_delivery_required");
    expect(alerts()).toHaveLength(1);
  });

  it("a past-due notice that is parked raises only the past-due alert (one alert, not two)", async () => {
    Object.assign(inv(), { delivery_status: "queued", pending_past_due_notice: true, scheduled_send_at: "2026-10-28T16:05:00.000Z", delivery_attempts: 0 });
    h.resendReply = reply(502, "<html>Bad gateway</html>");
    await h.sweep();
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].context_key).toBe("invoice_past_due_notice_failed_inv-1");
  });
});
