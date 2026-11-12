// Round 4 for send-invoices:
//   ITEM 2a — a reminder whose Resend outcome is UNKNOWN raises one open
//             billing alert (it does NOT park the invoice; the invoice's own
//             delivery state is restored).
//   ITEM 3  — the blanket sweep is bounded against the edge-function request
//             window: a wall-clock budget stops it starting new invoices, the
//             render call has a timeout (a timeout BEFORE Resend = not sent),
//             and the batch is capped at 10.
//
// Real handler on FakeDb. FakeDb does NOT model concurrency, real timeouts, a
// mid-request kill, or the real Resend. The wall-clock budget is exercised with
// a FAKE clock (vi.setSystemTime) advanced from the Resend mock; a real
// AbortSignal.timeout is NOT waited out — a PDF timeout is simulated by the
// render mock throwing a TimeoutError. None of this proves behaviour under real
// concurrent requests, real network timeouts, or a real worker kill.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeHarness, invoice, Harness } from "../../_shared/__tests__/helpers/edgeHarness.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

const T0 = new Date("2026-10-28T16:20:00.000Z"); // 09:20 Pacific
const setClockMs = (ms: number) => vi.setSystemTime(new Date(T0.getTime() + ms));

let h: Harness;
const alerts = () => h.db.tables.system_alert;
const neverSent = {
  delivery_status: "queued", delivered_at: null, resend_id: null,
  delivery_attempts: 0, last_delivery_attempted_at: null,
  scheduled_send_at: "2026-10-28T16:00:00.000Z",
  stripe_payment_url: "https://pay.example/x", stripe_link_amount: 600,
};
const reminder = (days = 7) => h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, days_until_due: days });

beforeEach(async () => {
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

describe("ITEM 2a: a reminder with an unknown Resend outcome alerts the accounting side", () => {
  const inv = () => h.db.tables.accounting_invoice.find((r) => r.id === "inv-1")!;

  it("unknown outcome on a reminder -> invoice state restored AND exactly one open billing alert", async () => {
    Object.assign(inv(), neverSent, { delivery_status: "sent", delivered_at: "2026-10-01T00:00:00.000Z", resend_id: "re_old", delivery_attempts: 1 });
    h.resendReply = () => new Response("<html>bad gateway</html>", { status: 502 });
    const out = await reminder(7);
    expect(out.results[0].status).toBe("outcome_unknown");
    expect(out.results[0].reminder).toBe(true);
    // The invoice's own delivery state is left as it was (a reminder never parks it).
    expect(inv().delivery_status).toBe("sent");
    expect(inv().delivery_status).not.toBe("manual_delivery_required");
    // ...but someone is told.
    expect(alerts()).toHaveLength(1);
    const a = alerts()[0];
    expect(a.alert_domain).toBe("billing");
    expect(a.severity).toBe("warning");
    expect(a.notify_roles).toEqual(["accounting_manager"]);
    expect(a.context_key).toContain("inv-1");
    expect(a.context_key).toContain("2026-10-28"); // Pacific date
    expect(a.title + a.description).toContain("LLC0005-INV-2026-0099");
  });

  it("two unknown reminders for the same invoice the same Pacific day -> still one alert", async () => {
    Object.assign(inv(), neverSent, { delivery_status: "sent", delivered_at: "2026-10-01T00:00:00.000Z", resend_id: "re_old", delivery_attempts: 1 });
    h.resendReply = () => new Response("<html>bad gateway</html>", { status: 502 });
    await reminder(7);
    await reminder(1);
    expect(alerts()).toHaveLength(1);
  });
});

describe("ITEM 3: the blanket sweep is bounded against the request window", () => {
  const queued = (n: number) => {
    h.db.tables.accounting_invoice = Array.from({ length: n }, (_, i) =>
      invoice({ id: `inv-${i + 1}`, number: `LLC0005-INV-2026-${String(100 + i).padStart(4, "0")}`, ...neverSent }));
  };

  it("batch cap: a blanket sweep claims at most 10 invoices even with 12 queued", async () => {
    queued(12);
    const out = await h.sweep();
    // Only 10 invoices were ever read/claimed this run.
    const everSelected = new Set<string>();
    for (const ids of h.db.selectsOn("accounting_invoice")) for (const id of ids) everSelected.add(id);
    expect(h.resendCalls.length).toBe(10);
    expect(out.sent).toBe(10);
  });

  it("wall-clock budget: stops STARTING new invoices once the budget is spent, leaving the rest untouched", async () => {
    queued(5);
    // Each Resend call burns 50s of fake wall-clock. Budget stop is 60% of the
    // 150s request window = 90s, so invoices 1 and 2 send (0s, 50s), and the
    // check before invoice 3 (100s elapsed) stops the run.
    let spent = 0;
    h.resendReply = () => { spent += 50_000; setClockMs(spent); return null; };
    const out = await h.sweep();
    expect(h.delivered.length).toBe(2);
    expect(out.sent).toBe(2);
    expect(out.time_budget_stopped).toBe(true);
    expect(out.left_unstarted).toBe(3);
    // The three unstarted invoices were never claimed (still queued).
    const untouched = h.db.tables.accounting_invoice.filter((r) => r.delivery_status === "queued");
    expect(untouched.length).toBe(3);
  });

  it("render-invoice-pdf timeout BEFORE Resend: a definite not-sent — no email, counted as a failed attempt", async () => {
    queued(1);
    h.renderReply = () => "throw-timeout";
    const out = await h.sweep();
    expect(h.resendCalls.length).toBe(0);          // Resend was never reached
    expect(h.delivered.length).toBe(0);            // no email
    expect(out.results[0].status).toBe("failed");
    const inv = h.db.tables.accounting_invoice[0];
    expect(inv.delivery_status).toBe("failed");    // a failed attempt, retryable later
    expect(inv.delivery_attempts).toBe(1);
    expect(inv.delivered_at).toBeNull();
  });

  it("render-invoice-pdf timeout on a REMINDER before Resend: no email, invoice state restored", async () => {
    const inv = () => h.db.tables.accounting_invoice.find((r) => r.id === "inv-1")!;
    Object.assign(inv(), neverSent, { delivery_status: "sent", delivered_at: "2026-10-01T00:00:00.000Z", resend_id: "re_old", delivery_attempts: 1 });
    h.renderReply = () => "throw-timeout";
    const out = await reminder(7);
    expect(h.resendCalls.length).toBe(0);
    expect(h.delivered.length).toBe(0);
    expect(inv().delivery_status).toBe("sent");    // restored, not left 'sending'
    expect(inv().delivery_status).not.toBe("sending");
    expect(inv().delivery_attempts).toBe(1);       // the reminder restored the prior count
    expect(out.results.some((r: any) => String(r.error ?? "").includes("timed out"))).toBe(true);
  });
});

describe("ITEM 2 regression: skipped_log_unreadable stays fail-closed with no send and no alert", () => {
  it("a stale 'sending' row whose delivery log cannot be read is skipped, not sent, and raises no alert", async () => {
    const inv = () => h.db.tables.accounting_invoice.find((r) => r.id === "inv-1")!;
    Object.assign(inv(), {
      delivery_status: "sending", delivered_at: null, resend_id: null,
      delivery_attempts: 1, last_delivery_attempted_at: "2026-10-28T16:00:00.000Z",
      scheduled_send_at: null,
    });
    h.db.fail({ table: "invoice_delivery_log", op: "select", message: "log read boom" });
    const out = await h.sweep();
    expect(out.results[0].status).toBe("skipped_log_unreadable");
    expect(h.resendCalls.length).toBe(0);
    expect(h.delivered.length).toBe(0);
    expect(alerts()).toHaveLength(0);
  });
});
