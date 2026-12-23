// Round 5 for send-invoices:
//   ITEM 3 — repeat-send guard on an explicit, single-invoice, non-reminder,
//            REAL send: refuse 409 {code:"already_sent"} when the invoice shows
//            a prior send, unless confirm_resend. Stable Idempotency-Key for a
//            first explicit send; a fresh key for a deliberate confirm_resend.
//   ITEM 4 — a Stripe timeout BEFORE Resend is a not-sent (reminder state
//            restored, no email).
//
// Real handler on FakeDb. FakeDb does NOT model concurrency, real timeouts, a
// mid-request kill, or the real Resend/Stripe. The Stripe timeout is simulated
// by the harness throwing a TimeoutError, not by waiting out a real signal.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeHarness, invoice, Harness, SVC } from "../../_shared/__tests__/helpers/edgeHarness.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

let h: Harness;
const inv = () => h.db.tables.accounting_invoice.find((r) => r.id === "inv-1")!;
const neverSent = {
  delivery_status: "queued", delivered_at: null, resend_id: null,
  delivery_attempts: 0, last_delivery_attempted_at: null, scheduled_send_at: "2026-11-11T16:00:00.000Z",
  stripe_payment_url: "https://pay.example/x", stripe_link_amount: 600,
};

// Call the handler directly so the HTTP status is visible.
const rawSend = async (body: Record<string, unknown>) => {
  const resp = await h.sendInvoices(new Request("http://edge/send-invoices", {
    method: "POST", headers: { Authorization: `Bearer ${SVC}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
  return { status: resp.status, body: await resp.json() };
};

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h = await makeHarness(() => import("../index.ts"), () => import("../../send-collections-reminders/index.ts"));
  h.db.tables.accounting_invoice = [invoice()]; // default: already 'sent'
  h.db.tables.app_config = [{ key: "email_sandbox", value: "off" }, { key: "invoice_auto_send_paused", value: "false" }]; // real sends
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ITEM 3: repeat-send guard on an already-sent invoice", () => {
  it("a second explicit send (no confirm_resend) returns 409 already_sent and sends nothing", async () => {
    const { status, body } = await rawSend({ invoice_id: "inv-1" });
    expect(status).toBe(409);
    expect(body.code).toBe("already_sent");
    expect(body.sent_at).toBeTruthy();
    expect(h.resendCalls.length).toBe(0);
    expect(h.delivered.length).toBe(0);
  });

  it("the 409 leaves all five delivery fields unchanged", async () => {
    const before = { ...inv() };
    await rawSend({ invoice_id: "inv-1" });
    const after = inv();
    for (const f of ["delivery_status", "delivery_attempts", "last_delivery_attempted_at", "delivered_at", "resend_id"]) {
      expect(after[f]).toBe(before[f]);
    }
  });

  it("confirm_resend:true sends the invoice again", async () => {
    const { status, body } = await rawSend({ invoice_id: "inv-1", confirm_resend: true });
    expect(status).toBe(200);
    expect(body.sent).toBe(1);
    expect(h.delivered.length).toBe(1);
  });

  it("a real delivery-log row alone (no row fields) also triggers the 409", async () => {
    Object.assign(inv(), neverSent); // no markers on the invoice row itself
    h.db.tables.invoice_delivery_log = [{ invoice_id: "inv-1", resend_id: "re_log", error: null, sandbox: false, sent_at: "2026-11-01T00:00:00.000Z" }];
    const { status, body } = await rawSend({ invoice_id: "inv-1" });
    expect(status).toBe(409);
    expect(body.code).toBe("already_sent");
    expect(h.resendCalls.length).toBe(0);
  });

  it("a past-due notice is exempt: it sends even though delivered_at is set", async () => {
    Object.assign(inv(), { pending_past_due_notice: true, delivery_status: "queued", scheduled_send_at: "2026-11-11T16:00:00.000Z", delivery_attempts: 0 });
    const { status, body } = await rawSend({ invoice_id: "inv-1" });
    expect(status).toBe(200);
    expect(body.sent).toBe(1);
  });

  it("a FIRST explicit send of a never-sent invoice is not blocked", async () => {
    Object.assign(inv(), neverSent);
    const { status, body } = await rawSend({ invoice_id: "inv-1" });
    expect(status).toBe(200);
    expect(body.sent).toBe(1);
  });

  it("sandbox send is unaffected by the guard (goes to bookkeeping)", async () => {
    h.db.tables.app_config = [{ key: "email_sandbox", value: "on" }, { key: "invoice_auto_send_paused", value: "false" }];
    const { status, body } = await rawSend({ invoice_id: "inv-1" }); // already 'sent', but sandbox
    expect(status).toBe(200);
    expect(body.sent).toBe(1);
  });

  it("the reminder path is unaffected by the guard", async () => {
    const out = await h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, days_until_due: 7 });
    expect(out.sent).toBe(1);
    expect(h.delivered.length).toBe(1);
  });
});

describe("ITEM 3b: idempotency key for explicit sends", () => {
  it("a first explicit send uses a STABLE key, so a client retry (row not yet updated) does not duplicate", async () => {
    Object.assign(inv(), neverSent);
    await rawSend({ invoice_id: "inv-1" });
    expect(h.delivered.length).toBe(1);
    const firstKey = h.resendKeys[0];
    // Simulate BOTH the 'sent' write and the delivery-log write being lost, so
    // the 409 guard (which checks the row and the log) does not catch the retry
    // — leaving only the stable Idempotency-Key to stop the duplicate.
    Object.assign(inv(), neverSent);
    h.db.tables.invoice_delivery_log = [];
    await rawSend({ invoice_id: "inv-1" });
    expect(h.resendKeys[1]).toBe(firstKey);     // same stable key
    expect(h.delivered.length).toBe(1);          // idempotent replay, no 2nd email
  });

  it("two deliberate confirm_resend sends get different keys and both deliver", async () => {
    await rawSend({ invoice_id: "inv-1", confirm_resend: true });
    await rawSend({ invoice_id: "inv-1", confirm_resend: true });
    expect(h.resendKeys[1]).not.toBe(h.resendKeys[0]);
    expect(h.delivered.length).toBe(2);
  });
});

describe("ITEM 4: a Stripe timeout before Resend is a not-sent", () => {
  it("reminder send: Stripe price call times out -> no email, invoice state restored", async () => {
    // 'sent' invoice with no pay link yet, so the send must build one (Stripe).
    Object.assign(inv(), { delivery_status: "sent", delivered_at: "2026-10-01T00:00:00.000Z", resend_id: "re_old", delivery_attempts: 1, stripe_payment_url: null, stripe_link_amount: null });
    h.stripeReply = () => "throw-timeout";
    const out = await h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, days_until_due: 7 });
    expect(h.stripeCalls.length).toBeGreaterThanOrEqual(1);
    expect(h.resendCalls.length).toBe(0);   // Resend never reached
    expect(h.delivered.length).toBe(0);     // no email
    expect(inv().delivery_status).toBe("sent"); // restored, not left 'sending'
    expect(out.results.some((r: any) => String(r.error ?? "").includes("Stripe timed out"))).toBe(true);
  });
});
