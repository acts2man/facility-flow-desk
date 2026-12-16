// Round 6 for send-invoices — close the guard gap (Item 1): an explicit,
// single-invoice, non-reminder REAL send is also refused (409 "possibly_sent")
// when the invoice is parked manual_delivery_required, or when the latest real
// invoice_delivery_log row is an "outcome unknown" row — both cases where a
// previous send MAY have reached the payer. confirm_resend overrides.
//
// Real handler on FakeDb. FakeDb does NOT model concurrency, real timeouts, a
// mid-request kill, or the real Resend/Stripe.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeHarness, invoice, Harness, SVC } from "../../_shared/__tests__/helpers/edgeHarness.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

let h: Harness;
const inv = () => h.db.tables.accounting_invoice.find((r) => r.id === "inv-1")!;
const cleanQueued = {
  delivery_status: "queued", delivered_at: null, resend_id: null,
  delivery_attempts: 0, last_delivery_attempted_at: null, scheduled_send_at: "2026-11-11T16:00:00.000Z",
  stripe_payment_url: "https://pay.example/x", stripe_link_amount: 600, pending_past_due_notice: false,
};

const rawSend = async (body: unknown) => {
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
  h.db.tables.accounting_invoice = [invoice()];
  h.db.tables.app_config = [{ key: "email_sandbox", value: "off" }, { key: "invoice_auto_send_paused", value: "false" }]; // real sends
});

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("ITEM 1: possibly_sent guard", () => {
  it("manual_delivery_required -> 409 possibly_sent, five delivery fields unchanged, nothing sent", async () => {
    Object.assign(inv(), cleanQueued, { delivery_status: "manual_delivery_required", delivery_attempts: 2, last_delivery_attempted_at: "2026-11-10T00:00:00.000Z" });
    const before = { ...inv() };
    const { status, body } = await rawSend({ invoice_id: "inv-1" });
    expect(status).toBe(409);
    expect(body.code).toBe("possibly_sent");
    expect(String(body.error)).toMatch(/previous send may have gone out/i);
    expect(h.resendCalls.length).toBe(0);
    for (const f of ["delivery_status", "delivery_attempts", "last_delivery_attempted_at", "delivered_at", "resend_id"]) {
      expect(inv()[f]).toBe(before[f]);
    }
  });

  it("latest real log row is an 'outcome unknown' row -> 409 possibly_sent, nothing sent", async () => {
    Object.assign(inv(), cleanQueued, { delivery_status: "failed" }); // row shows no delivered send
    h.db.tables.invoice_delivery_log = [
      { invoice_id: "inv-1", resend_id: null, error: "outcome unknown: Resend answered HTTP 502", sandbox: false, sent_at: "2026-11-10T00:00:00.000Z" },
    ];
    const { status, body } = await rawSend({ invoice_id: "inv-1" });
    expect(status).toBe(409);
    expect(body.code).toBe("possibly_sent");
    expect(h.resendCalls.length).toBe(0);
  });

  it("confirm_resend overrides possibly_sent and sends", async () => {
    Object.assign(inv(), cleanQueued, { delivery_status: "manual_delivery_required", delivery_email: "payer@example.com" });
    const { status, body } = await rawSend({ invoice_id: "inv-1", confirm_resend: true });
    expect(status).toBe(200);
    expect(body.sent).toBe(1);
    expect(h.delivered.length).toBe(1);
  });

  it("a clean queued invoice with no log still sends once (no false possibly_sent)", async () => {
    Object.assign(inv(), cleanQueued);
    h.db.tables.invoice_delivery_log = [];
    const { status, body } = await rawSend({ invoice_id: "inv-1" });
    expect(status).toBe(200);
    expect(body.sent).toBe(1);
  });

  it("a past-due notice parked manual_delivery_required is still EXEMPT (sends without confirm)", async () => {
    Object.assign(inv(), cleanQueued, { delivery_status: "manual_delivery_required", pending_past_due_notice: true, delivery_email: "payer@example.com" });
    const { status, body } = await rawSend({ invoice_id: "inv-1" });
    expect(status).toBe(200);
    expect(body.sent).toBe(1);
  });

  it("an accepted (resend_id) log row is still the DEFINITE already_sent, not possibly_sent", async () => {
    Object.assign(inv(), cleanQueued, { delivery_status: "failed" });
    h.db.tables.invoice_delivery_log = [
      { invoice_id: "inv-1", resend_id: "re_ok", error: null, sandbox: false, sent_at: "2026-11-10T00:00:00.000Z" },
    ];
    const { status, body } = await rawSend({ invoice_id: "inv-1" });
    expect(status).toBe(409);
    expect(body.code).toBe("already_sent");
  });
});
