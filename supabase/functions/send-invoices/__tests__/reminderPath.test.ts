// Runs the REAL send-invoices handler (../index.ts) against an in-memory fake
// of the Supabase client and a stubbed fetch (Resend, render-invoice-pdf).
// The fake evaluates the PostgREST filters the function builds — including
// the nested or()/and() strings of the sweep query and the claim — so the
// "simulated sweep" below selects rows with the function's own filter.
//
// What it pins (the 10/20 duplicate-email bug):
//   - a reminder on a 'sent' invoice leaves it 'sent' (success AND failure),
//   - exactly one invoice_delivery_log row per reminder send,
//   - the blanket sweep, run after the 15-minute stale window, selects zero
//     rows for it and emails nothing,
//   - the stale-'sending' retry skips an invoice already delivered once,
//   - the normal (non-reminder) send path still writes 'sent'.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

import { makeHarness, invoice, Harness } from "../../_shared/__tests__/helpers/edgeHarness.ts";

// ── Harness ──────────────────────────────────────────────────────────────────
const T0 = new Date("2026-10-28T16:20:00.000Z");

let h: Harness;
let resendFails: boolean;

const reminderCall = () => h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, days_until_due: 7, force_real: false });
const sweepCall = () => h.sweep();
const call = (body: Record<string, any>) => h.callSendInvoices(body);
const inv1 = () => h.db.tables.accounting_invoice.find((r) => r.id === "inv-1")!;
const logRows = () => (h.db.tables.invoice_delivery_log ?? []).filter((r) => r.invoice_id === "inv-1");
const invoiceSelects = () => h.db.selectsOn("accounting_invoice");

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  h = await makeHarness(() => import("../index.ts"), () => import("../../send-collections-reminders/index.ts"));
  h.db.tables.accounting_invoice = [invoice()];
  resendFails = false;
  h.resendRejects = () => resendFails;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ── Tests ────────────────────────────────────────────────────────────────────
describe("send-invoices reminder path", () => {
  it("a reminder on a 'sent' invoice leaves it 'sent', logs one row, and the sweep selects nothing", async () => {
    const out = await reminderCall();
    expect(out.results[0]).toMatchObject({ status: "sent", reminder: true });
    expect(h.resendCalls).toHaveLength(1);
    expect(h.resendCalls[0].subject).toMatch(/^Reminder: invoice/);

    const row = inv1();
    expect(row.delivery_status).toBe("sent");
    expect(row.delivery_attempts).toBe(1);
    expect(row.delivered_at).toBe("2026-10-01T17:00:00.000Z"); // reminder is not a delivery
    expect(row.resend_id).toBe("re_original");
    expect(logRows()).toHaveLength(1);
    expect(logRows()[0].resend_id).toBe("re_1");

    // 16 minutes later: past the 15-minute stale window the old code fell into.
    vi.setSystemTime(new Date(T0.getTime() + 16 * 60 * 1000));
    const nSel = invoiceSelects().length;
    const sweep = await sweepCall();
    expect(sweep.note).toBe("nothing to send");
    expect(invoiceSelects()[nSel]).toEqual([]);
    expect(h.resendCalls).toHaveLength(1);
    expect(logRows()).toHaveLength(1);
  });

  it("a FAILED reminder also restores 'sent', writes no 'failed', and the sweep selects nothing", async () => {
    resendFails = true;
    const out = await reminderCall();
    expect(out.results[0].status).toBe("failed");

    const row = inv1();
    expect(row.delivery_status).toBe("sent");
    expect(row.delivery_attempts).toBe(1);
    expect(row.last_delivery_error ?? null).toBeNull();
    expect(logRows()).toHaveLength(1);
    expect(logRows()[0].error).toMatch(/Too many requests/);

    vi.setSystemTime(new Date(T0.getTime() + 16 * 60 * 1000));
    const nSel = invoiceSelects().length;
    resendFails = false;
    const sweep = await sweepCall();
    expect(sweep.note).toBe("nothing to send");
    expect(invoiceSelects()[nSel]).toEqual([]);
    expect(h.resendCalls).toHaveLength(1);
  });

  it("restores whatever status the invoice had (e.g. 'manual_delivered', attempts 3)", async () => {
    Object.assign(inv1(), { delivery_status: "manual_delivered", delivery_attempts: 3 });
    await reminderCall();
    expect(inv1().delivery_status).toBe("manual_delivered");
    expect(inv1().delivery_attempts).toBe(3);
  });

  it("a reminder with no resolvable address does not park the invoice", async () => {
    h.db.tables.billing_profile[0].payer_email = null;
    const out = await reminderCall();
    expect(out.results[0].status).toBe("no_recipient");
    expect(inv1().delivery_status).toBe("sent");
    expect(h.resendCalls).toHaveLength(0);
  });

  it("a past-due notice sent with reminder:true keeps the normal path", async () => {
    inv1().pending_past_due_notice = true;
    await reminderCall();
    expect(inv1().delivery_status).toBe("sent");
    expect(inv1().resend_id).toBe("re_1");
    expect(inv1().pending_past_due_notice).toBe(false);
  });
});

describe("send-invoices normal path (unchanged)", () => {
  it("an explicit non-reminder send writes 'sent' with a new delivered_at and resend_id", async () => {
    Object.assign(inv1(), { delivery_status: "queued", delivered_at: null, resend_id: null });
    const out = await call({ invoice_ids: ["inv-1"] });
    expect(out.results[0].status).toBe("sent");
    expect(inv1().delivery_status).toBe("sent");
    expect(inv1().resend_id).toBe("re_1");
    expect(inv1().delivered_at).toBe(T0.toISOString());
    expect(logRows()).toHaveLength(1);
  });

  it("an explicit non-reminder send that fails is still marked 'failed'", async () => {
    resendFails = true;
    Object.assign(inv1(), { delivery_status: "queued", delivered_at: null, resend_id: null });
    await call({ invoice_ids: ["inv-1"] });
    expect(inv1().delivery_status).toBe("failed");
  });
});

describe("blanket sweep stale-'sending' retry", () => {
  const stale = { delivery_status: "sending", last_delivery_attempted_at: "2026-10-28T16:00:00.000Z" };

  it("skips a stuck 'sending' invoice that was already delivered (delivered_at + resend_id)", async () => {
    Object.assign(inv1(), stale);
    const sweep = await sweepCall();
    expect(sweep.note).toBe("nothing to send");
    expect(h.resendCalls).toHaveLength(0);
    expect(inv1().delivery_status).toBe("sending");
  });

  it("still retries a stuck 'sending' invoice that was never delivered", async () => {
    Object.assign(inv1(), stale, { delivered_at: null, resend_id: null });
    const sweep = await sweepCall();
    expect(sweep.sent).toBe(1);
    expect(inv1().delivery_status).toBe("sent");
  });

  it("still sends a due 'queued' invoice", async () => {
    Object.assign(inv1(), { delivery_status: "queued", scheduled_send_at: "2026-10-28T16:00:00.000Z", delivered_at: null, resend_id: null });
    const sweep = await sweepCall();
    expect(sweep.sent).toBe(1);
  });
});
