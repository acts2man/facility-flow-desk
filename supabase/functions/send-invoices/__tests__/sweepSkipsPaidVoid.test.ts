// The blanket sweep (cron job 16, currently OFF) must never pick up an invoice
// that is paid, void, or has no balance left, whatever its delivery_status says.
// Before this guard the sweep's selection looked only at delivery_status, so a
// queued "past due, a late fee has been applied" notice on an invoice that was
// already paid or void would have been emailed to the payer.
//
// Scope of the guard: the SWEEP selection only. A person pressing Send Now /
// Resend on any invoice (explicit invoice_id / invoice_ids) is unchanged and is
// pinned below.
//
// Runs the real handler on FakeDb with Resend stubbed. FakeDb does NOT model
// concurrency; nothing here says anything about concurrent runs or real Resend.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeHarness, invoice, Harness } from "../../_shared/__tests__/helpers/edgeHarness.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

const T0 = new Date("2026-10-28T16:20:00.000Z");

let h: Harness;
const row = (id = "inv-1") => h.db.tables.accounting_invoice.find((r) => r.id === id)!;
const snap = (id = "inv-1") => JSON.stringify(row(id));

// The four shapes a sweep can select. Each one is "due" for the sweep today.
const SHAPES: Record<string, Record<string, unknown>> = {
  "queued and due (first delivery)": {
    delivery_status: "queued", delivered_at: null, resend_id: null, delivery_attempts: 0,
    last_delivery_attempted_at: null, scheduled_send_at: "2026-10-28T16:00:00.000Z",
  },
  "queued past-due notice (already delivered once, late fee applied)": {
    delivery_status: "queued", pending_past_due_notice: true, delivery_attempts: 1,
    scheduled_send_at: "2026-10-28T16:00:00.000Z",
  },
  "stale 'sending' retry": {
    delivery_status: "sending", delivered_at: null, resend_id: null, delivery_attempts: 1,
    last_delivery_attempted_at: "2026-10-28T16:00:00.000Z", scheduled_send_at: null,
  },
  "'failed' retry (never delivered)": {
    delivery_status: "failed", delivered_at: null, resend_id: null, delivery_attempts: 1,
    last_delivery_attempted_at: "2026-10-28T10:00:00.000Z", scheduled_send_at: null,
  },
  "'failed' past-due notice": {
    delivery_status: "failed", pending_past_due_notice: true, delivery_attempts: 1,
    last_delivery_attempted_at: "2026-10-28T10:00:00.000Z", scheduled_send_at: null,
  },
};

// Money state that must be sent / must not be sent. One condition per case so a
// guard with any one clause removed fails at least one of them.
const OPEN_WITH_BALANCE = { status: "open", balance: 600, voided_at: null };
const NOT_SENDABLE: Record<string, Record<string, unknown>> = {
  "paid, zero balance": { status: "paid", balance: 0 },
  "paid but a positive balance on the row": { status: "paid", balance: 50 },
  "void with voided_at, zero balance": { status: "void", balance: 0, voided_at: "2026-10-20T12:00:00.000Z" },
  "void WITHOUT voided_at (live has 41 of these)": { status: "void", balance: 0, voided_at: null },
  "void with a positive balance (live has these)": { status: "void", balance: 3040.5, voided_at: null },
  "open but voided_at is set": { status: "open", balance: 600, voided_at: "2026-10-20T12:00:00.000Z" },
  "open but zero balance": { status: "open", balance: 0 },
  "open but balance is null": { status: "open", balance: null },
  "write_off, zero balance": { status: "write_off", balance: 0 },
  "credit_memo, negative balance": { status: "credit_memo", balance: -5000 },
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  h = await makeHarness(() => import("../index.ts"), () => import("../../send-collections-reminders/index.ts"));
  h.db.tables.accounting_invoice = [invoice()];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(Object.entries(SHAPES))("sweep selection: %s", (_shapeName, shape) => {
  it("still sends it when the invoice is open with a balance", async () => {
    Object.assign(row(), shape, OPEN_WITH_BALANCE);
    const out = await h.sweep();
    expect(out.sent).toBe(1);
    expect(h.resendCalls).toHaveLength(1);
  });

  it.each(Object.entries(NOT_SENDABLE))("does NOT send it: %s", async (_name, money) => {
    Object.assign(row(), shape, money);
    const before = snap();
    const out = await h.sweep();
    expect(out.sent).toBe(0);
    expect(out.failed).toBe(0);
    expect(out.note).toBe("nothing to send");
    expect(h.resendCalls).toHaveLength(0);   // zero Resend calls
    expect(h.renderCalls).toHaveLength(0);   // never even rendered a PDF
    expect(snap()).toBe(before);             // no write to the row (not even a claim)
    expect(h.db.tables.invoice_delivery_log).toHaveLength(0);
    expect(h.db.tables.system_alert).toHaveLength(0);
  });
});

describe("mixed batch", () => {
  it("sends the open invoice and leaves the paid and void ones exactly as they were", async () => {
    const due = SHAPES["queued and due (first delivery)"];
    const notice = SHAPES["queued past-due notice (already delivered once, late fee applied)"];
    h.db.tables.accounting_invoice = [
      invoice({ id: "open-1", number: "LLC0005-INV-2026-0101", ...due, ...OPEN_WITH_BALANCE }),
      invoice({ id: "paid-1", number: "LLC0005-INV-2026-0102", ...due, status: "paid", balance: 0 }),
      invoice({ id: "paid-2", number: "LLC0005-INV-2026-0103", ...notice, status: "paid", balance: 0 }),
      invoice({ id: "void-1", number: "LLC0005-INV-2026-0104", ...notice, status: "void", balance: 0, voided_at: "2026-10-20T12:00:00.000Z" }),
    ];
    const before = { p1: snap("paid-1"), p2: snap("paid-2"), v1: snap("void-1") };
    const out = await h.sweep();
    expect(out.sent).toBe(1);
    expect(h.resendCalls).toHaveLength(1);
    expect(out.results.map((r: any) => r.number)).toEqual(["LLC0005-INV-2026-0101"]);
    expect(row("open-1").delivery_status).toBe("sent");
    expect({ p1: snap("paid-1"), p2: snap("paid-2"), v1: snap("void-1") }).toEqual(before);
  });
});

describe("a person pressing Send Now / Resend is unchanged (explicit ids are NOT swept)", () => {
  const due = SHAPES["queued and due (first delivery)"];

  it("Send Now on a paid invoice that was never sent still sends", async () => {
    Object.assign(row(), due, { status: "paid", balance: 0 });
    const out = await h.callSendInvoices({ invoice_id: "inv-1" });
    expect(out.results[0].status).toBe("sent");
    expect(h.resendCalls).toHaveLength(1);
  });

  it("invoice_ids on a void invoice still sends", async () => {
    Object.assign(row(), due, { status: "void", balance: 0, voided_at: "2026-10-20T12:00:00.000Z" });
    const out = await h.callSendInvoices({ invoice_ids: ["inv-1"] });
    expect(out.results[0].status).toBe("sent");
    expect(h.resendCalls).toHaveLength(1);
  });

  it("Resend on an already-delivered paid invoice: refused without confirm_resend, sends with it (as before)", async () => {
    Object.assign(row(), { status: "paid", balance: 0 }); // default fixture is already delivered
    const refused = await h.callSendInvoices({ invoice_id: "inv-1", force_real: true });
    expect(refused.ok).toBe(false);
    expect(h.resendCalls).toHaveLength(0);
    const sent = await h.callSendInvoices({ invoice_id: "inv-1", force_real: true, confirm_resend: true });
    expect(sent.results[0].status).toBe("sent");
    expect(h.resendCalls).toHaveLength(1);
  });
});
