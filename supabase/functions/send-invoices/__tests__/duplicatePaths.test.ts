// Duplicate-email paths in send-invoices found in review of #978.
// Runs the real handler on FakeDb. FakeDb does NOT model concurrency: the
// "between select and claim" cases interleave a write at a fixed point with a
// hook; they show the order-of-operations result, not real-world race safety.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeHarness, invoice, Harness } from "../../_shared/__tests__/helpers/edgeHarness.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

const T0 = new Date("2026-10-28T16:20:00.000Z");
const later = (min: number) => vi.setSystemTime(new Date(T0.getTime() + min * 60 * 1000));

let h: Harness;
const inv = (id = "inv-1") => h.db.tables.accounting_invoice.find((r) => r.id === id)!;
const reminder = (ids = ["inv-1"]) => h.callSendInvoices({ invoice_ids: ids, reminder: true, days_until_due: 7 });
const explicitSend = (ids = ["inv-1"]) => h.callSendInvoices({ invoice_ids: ids });
const neverSent = { delivery_status: "queued", delivered_at: null, resend_id: null, delivery_attempts: 0, last_delivery_attempted_at: null };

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

describe("FIX 1: the reminder restore only undoes its own claim", () => {
  it("sweep sends and writes 'sent' between the reminder's select and its claim -> invoice ends 'sent', next sweep selects nothing", async () => {
    Object.assign(inv(), neverSent, { scheduled_send_at: "2026-10-28T16:00:00.000Z" });
    let fired = false;
    h.db.hooks.beforeUpdate = (table, patch) => {
      // The reminder is about to claim. In between, the sweep has delivered it.
      if (!fired && table === "accounting_invoice" && patch.delivery_status === "sending") {
        fired = true;
        Object.assign(inv(), {
          delivery_status: "sent", delivered_at: "2026-10-28T16:19:30.000Z",
          resend_id: "re_sweep", delivery_attempts: 1, last_delivery_attempted_at: "2026-10-28T16:19:00.000Z",
        });
      }
    };
    await reminder();
    h.db.hooks.beforeUpdate = undefined;
    expect(inv().delivery_status).toBe("sent");
    expect(inv().resend_id).toBe("re_sweep");

    later(16);
    const before = h.resendCalls.length;
    const sweep = await h.sweep();
    expect(sweep.note).toBe("nothing to send");
    expect(h.resendCalls.length).toBe(before);
  });

  it("does not overwrite a row that someone else re-claimed while the reminder was sending", async () => {
    h.resendRejects = () => {
      // During the reminder's Resend call, another sender holds a newer claim.
      Object.assign(inv(), { delivery_status: "sending", last_delivery_attempted_at: "2026-10-28T16:20:00.500Z", delivery_attempts: 1 });
      return false;
    };
    // Make the timestamps differ from the reminder's own claim stamp.
    vi.setSystemTime(new Date("2026-10-28T16:20:00.000Z"));
    await reminder();
    expect(inv().delivery_status).toBe("sending");
    expect(inv().last_delivery_attempted_at).toBe("2026-10-28T16:20:00.500Z");
  });

  it("restores last_delivery_attempted_at as well as status and attempts", async () => {
    await reminder();
    expect(inv().delivery_status).toBe("sent");
    expect(inv().delivery_attempts).toBe(1);
    expect(inv().last_delivery_attempted_at).toBe("2026-10-01T16:59:00.000Z");
  });

  it("checks the restore write's error and reports it", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    h.db.fail({ table: "accounting_invoice", op: "update", match: (p) => p.delivery_status === "sent" && !("delivered_at" in p), message: "boom restore" });
    const out = await reminder();
    expect(out.results[0].restore_error).toMatch(/boom restore/);
    expect(err.mock.calls.flat().join(" ")).toMatch(/boom restore/);
  });
});

describe("FIX 3: a failed 'sent' write after Resend accepted the email", () => {
  it("explicit send: the 'sent' update fails -> reported, and the sweep does not send it again", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    Object.assign(inv(), neverSent);
    h.db.fail({ table: "accounting_invoice", op: "update", match: (p) => "delivered_at" in p, message: "boom sent write" });
    const out = await explicitSend();
    expect(out.results[0].status).toBe("sent");
    expect(out.results[0].state_write_error).toMatch(/boom sent write/);
    expect(err.mock.calls.flat().join(" ")).toMatch(/boom sent write/);
    expect(h.resendCalls).toHaveLength(1);

    later(16);
    await h.sweep();
    later(60 * 30); // 30 hours: still no second email
    await h.sweep();
    expect(h.resendCalls).toHaveLength(1);
  });

  it("sweep send: the 'sent' update fails -> the next sweep does not send it again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    Object.assign(inv(), neverSent, { scheduled_send_at: "2026-10-28T16:00:00.000Z" });
    h.db.fail({ table: "accounting_invoice", op: "update", match: (p) => "delivered_at" in p, message: "boom sent write" });
    await h.sweep();
    expect(h.resendCalls).toHaveLength(1);
    later(16);
    await h.sweep();
    expect(h.resendCalls).toHaveLength(1);
  });
});

describe("stuck 'sending' / 'failed' rows that were already delivered (sweep)", () => {
  const stale = { delivery_status: "sending", last_delivery_attempted_at: "2026-10-28T16:00:00.000Z" };

  it("only delivered_at set -> not re-sent", async () => {
    Object.assign(inv(), stale, { resend_id: null });
    await h.sweep();
    expect(h.resendCalls).toHaveLength(0);
  });

  it("only resend_id set -> not re-sent", async () => {
    Object.assign(inv(), stale, { delivered_at: null });
    await h.sweep();
    expect(h.resendCalls).toHaveLength(0);
  });

  it("'failed' but delivered before (delivered_at / resend_id) -> not re-sent", async () => {
    Object.assign(inv(), { delivery_status: "failed", delivery_attempts: 1 });
    await h.sweep();
    expect(h.resendCalls).toHaveLength(0);
  });

  it("never delivered and no successful send logged since its last claim -> still retried", async () => {
    Object.assign(inv(), stale, { delivered_at: null, resend_id: null });
    const out = await h.sweep();
    expect(out.sent).toBe(1);
  });
});

describe("reminder on an invoice that was never delivered", () => {
  it("prior 'queued': status, attempts and timestamp restored; the sweep then sends the invoice itself once", async () => {
    Object.assign(inv(), neverSent, { scheduled_send_at: "2026-10-28T16:00:00.000Z" });
    await reminder();
    expect(inv().delivery_status).toBe("queued");
    expect(inv().delivery_attempts).toBe(0);
    expect(inv().last_delivery_attempted_at).toBeNull();
    later(16);
    const out = await h.sweep();
    // Pinned behavior: a queued invoice's FIRST delivery still goes out.
    expect(out.sent).toBe(1);
    expect(h.resendCalls.map((c) => c.subject)).toEqual([
      expect.stringMatching(/^Reminder:/), expect.stringMatching(/^Invoice /),
    ]);
    later(32);
    await h.sweep();
    expect(h.resendCalls).toHaveLength(2);
  });

  it("prior 'failed': restored; the sweep does not auto-retry it after a successful reminder and hands it to a person", async () => {
    Object.assign(inv(), neverSent, { delivery_status: "failed", delivery_attempts: 2, last_delivery_attempted_at: "2026-10-28T10:00:00.000Z" });
    await reminder();
    expect(inv().delivery_status).toBe("failed");
    expect(inv().delivery_attempts).toBe(2);
    later(16);
    await h.sweep();
    expect(h.resendCalls).toHaveLength(1);
    expect(inv().delivery_status).toBe("manual_delivery_required");
  });
});

describe("reminder address check uses the address send-invoices will really send to", () => {
  it("a blank-but-not-null field earlier in the chain is not silently used", async () => {
    // collections_invoice_recipient() skips "   " and finds payer_email;
    // send-invoices' ?? chain stops at "   ".
    h.db.tables.billing_profile[0].billing_contact_email = "   ";
    const out = await reminder();
    expect(out.results[0].status).toBe("bad_address");
    expect(h.resendCalls).toHaveLength(0);
    expect(inv().delivery_status).toBe("sent");
  });
});

describe("sandbox reminder", () => {
  it("goes to bookkeeping, restores state, and the sweep does nothing while sandbox is on", async () => {
    h.db.tables.app_config[0].value = "on";
    const out = await reminder();
    expect(out.results[0].status).toBe("sent");
    expect(h.resendCalls[0].subject).toMatch(/^\[SANDBOX\] Reminder:/);
    expect(h.resendCalls[0].to).not.toContain("payer@example.com");
    expect(inv().delivery_status).toBe("sent");
    const log = h.db.tables.invoice_delivery_log;
    expect(log).toHaveLength(1);
    expect(log[0].sandbox).toBe(true);
    later(16);
    const sweep = await h.sweep();
    expect(sweep.skipped).toBe("sandbox_on");
    expect(h.resendCalls).toHaveLength(1);
  });
});

describe("two explicit sends of the same invoice (a person's action)", () => {
  it("one after the other: sends twice (pinned; FakeDb cannot show overlap)", async () => {
    Object.assign(inv(), neverSent);
    await explicitSend();
    await explicitSend();
    expect(h.resendCalls).toHaveLength(2);
  });

  it("second send while the first claim is fresh 'sending': skipped", async () => {
    Object.assign(inv(), { delivery_status: "sending", last_delivery_attempted_at: "2026-10-28T16:19:00.000Z" });
    const out = await explicitSend();
    expect(out.results[0].status).toBe("skipped_already_claimed");
    expect(h.resendCalls).toHaveLength(0);
  });
});
