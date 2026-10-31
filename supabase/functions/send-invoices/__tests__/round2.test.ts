// Round 2 review findings for send-invoices (past-due notices, record writes,
// unknown Resend outcomes). Real handler on FakeDb. FakeDb does NOT model
// concurrency; "dies after claim" is simulated by writing the row state a
// killed run would leave behind.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeHarness, invoice, Harness } from "../../_shared/__tests__/helpers/edgeHarness.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

const T0 = new Date("2026-10-28T16:20:00.000Z");
let clockMin = 0;
const advance = (min: number) => { clockMin += min; vi.setSystemTime(new Date(T0.getTime() + clockMin * 60 * 1000)); };

let h: Harness;
let errors: string[];
const inv = () => h.db.tables.accounting_invoice.find((r) => r.id === "inv-1")!;
const alerts = () => h.db.tables.system_alert;
const explicitSend = () => h.callSendInvoices({ invoice_ids: ["inv-1"] });

// What run_late_fees leaves on an invoice that was already delivered.
const pastDueQueued = (over: Record<string, any> = {}) => ({
  delivery_status: "queued", pending_past_due_notice: true,
  scheduled_send_at: "2026-10-28T16:05:00.000Z",
  delivered_at: "2026-10-01T17:00:00.000Z", resend_id: "re_original",
  delivery_attempts: 0, ...over,
});

beforeEach(async () => {
  clockMin = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...a: any[]) => { errors.push(a.join(" ")); });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h = await makeHarness(() => import("../index.ts"), () => import("../../send-collections-reminders/index.ts"));
  h.db.tables.accounting_invoice = [invoice()];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("FIX A: a past-due notice that cannot be sent is never silently dropped", () => {
  it("fails once -> retried by the next sweep and sent", async () => {
    Object.assign(inv(), pastDueQueued());
    h.resendRejects = (_p, n) => n === 1;
    const first = await h.sweep();
    expect(first.results[0].status).toBe("failed");
    expect(inv().delivery_status).toBe("failed");
    advance(10);
    const second = await h.sweep();
    expect(second.sent).toBe(1);
    expect(h.resendCalls).toHaveLength(2);
    expect(h.resendCalls[1].subject).toMatch(/^Past due:/);
    expect(inv().delivery_status).toBe("sent");
    expect(inv().pending_past_due_notice).toBe(false);
    expect(alerts()).toHaveLength(0);
  });

  it("fails 5 times -> manual_delivery_required, last_delivery_error names the past-due notice, exactly one alert", async () => {
    Object.assign(inv(), pastDueQueued());
    h.resendRejects = () => true;
    for (let i = 0; i < 8; i++) { await h.sweep(); advance(10); }
    expect(h.resendCalls).toHaveLength(5);
    expect(inv().delivery_status).toBe("manual_delivery_required");
    expect(inv().last_delivery_error).toMatch(/past-due notice/i);
    expect(alerts()).toHaveLength(1);
    const a = alerts()[0];
    expect(a.alert_domain).toBe("billing");
    expect(a.notify_roles).toEqual(["accounting_manager"]);
    expect(a.context_key).toBe("invoice_past_due_notice_failed_inv-1");
    expect(a.resolved_at ?? null).toBeNull();
  });

  it("an open alert for the invoice already exists -> no second alert", async () => {
    h.db.tables.system_alert.push({ id: "a0", context_key: "invoice_past_due_notice_failed_inv-1", resolved_at: null });
    Object.assign(inv(), pastDueQueued({ delivery_attempts: 4 }));
    h.resendRejects = () => true;
    await h.sweep();
    expect(inv().delivery_status).toBe("manual_delivery_required");
    expect(alerts()).toHaveLength(1);
  });

  it("function died after the claim (attempts left) -> retried after the stale window", async () => {
    Object.assign(inv(), pastDueQueued({ delivery_status: "sending", delivery_attempts: 2, last_delivery_attempted_at: "2026-10-28T16:00:00.000Z" }));
    const out = await h.sweep();
    expect(out.sent).toBe(1);
    expect(inv().delivery_status).toBe("sent");
  });

  it("function died after the claim on the 5th attempt -> manual_delivery_required + one alert, no email", async () => {
    Object.assign(inv(), pastDueQueued({ delivery_status: "sending", delivery_attempts: 5, last_delivery_attempted_at: "2026-10-28T16:00:00.000Z" }));
    await h.sweep();
    advance(20);
    await h.sweep();
    expect(h.resendCalls).toHaveLength(0);
    expect(inv().delivery_status).toBe("manual_delivery_required");
    expect(inv().last_delivery_error).toMatch(/past-due notice/i);
    expect(alerts()).toHaveLength(1);
  });

  it("an ordinary (not past-due) delivered 'failed' row is still never auto re-sent (Leadership decision)", async () => {
    Object.assign(inv(), { delivery_status: "failed", delivery_attempts: 1, pending_past_due_notice: false });
    await h.sweep();
    expect(h.resendCalls).toHaveLength(0);
  });
});

describe("FIX B: record writes after Resend accepted, and unknown outcomes", () => {
  const neverSent = { delivery_status: "queued", delivered_at: null, resend_id: null, delivery_attempts: 0, last_delivery_attempted_at: null };

  it("delivery-log insert fails once -> retried once, one log row", async () => {
    Object.assign(inv(), neverSent);
    h.db.fail({ table: "invoice_delivery_log", op: "insert", message: "boom log" });
    await explicitSend();
    expect(h.db.tables.invoice_delivery_log).toHaveLength(1);
    expect(inv().delivery_status).toBe("sent");
  });

  it("log insert fails twice, 'sent' write ok -> 'sent', and the failure is logged loudly", async () => {
    Object.assign(inv(), neverSent);
    h.db.fail({ table: "invoice_delivery_log", op: "insert", message: "boom log", times: 2 });
    await explicitSend();
    expect(inv().delivery_status).toBe("sent");
    expect(errors.join("\n")).toMatch(/invoice_delivery_log.*boom log/);
  });

  it("log insert AND 'sent' write fail -> manual_delivery_required 'Do not resend'; the sweep never re-sends", async () => {
    Object.assign(inv(), neverSent);
    h.db.fail({ table: "invoice_delivery_log", op: "insert", message: "boom log", times: 2 });
    h.db.fail({ table: "accounting_invoice", op: "update", match: (p) => "delivered_at" in p, message: "boom sent" });
    await explicitSend();
    expect(inv().delivery_status).toBe("manual_delivery_required");
    expect(inv().last_delivery_error).toBe("Accepted by Resend re_1; record writes failed. Do not resend.");
    advance(16); await h.sweep();
    advance(60 * 30); await h.sweep();
    expect(h.resendCalls).toHaveLength(1);
  });

  it("...and if even the manual write fails, it is logged loudly", async () => {
    Object.assign(inv(), neverSent);
    h.db.fail({ table: "invoice_delivery_log", op: "insert", message: "boom log", times: 2 });
    h.db.fail({ table: "accounting_invoice", op: "update", match: (p) => "delivered_at" in p, message: "boom sent" });
    h.db.fail({ table: "accounting_invoice", op: "update", match: (p) => p.delivery_status === "manual_delivery_required", message: "boom manual" });
    await explicitSend();
    expect(errors.join("\n")).toMatch(/boom manual/);
  });

  it("Resend answers 200 with a non-JSON body -> outcome unknown, manual_delivery_required, never auto-retried", async () => {
    Object.assign(inv(), neverSent);
    h.resendRejects = () => "badjson";
    const out = await explicitSend();
    expect(out.results[0].status).toBe("outcome_unknown");
    expect(inv().delivery_status).toBe("manual_delivery_required");
    expect(inv().last_delivery_error).toMatch(/outcome unknown/i);
    h.resendRejects = () => false;
    advance(16); await h.sweep();
    advance(60 * 30); await h.sweep();
    expect(h.resendCalls).toHaveLength(1);
  });

  it("network error on the Resend call -> outcome unknown, manual_delivery_required, never auto-retried", async () => {
    Object.assign(inv(), neverSent, { scheduled_send_at: "2026-10-28T16:00:00.000Z" });
    h.resendRejects = () => "throw";
    const out = await h.sweep();
    expect(out.results[0].status).toBe("outcome_unknown");
    expect(inv().delivery_status).toBe("manual_delivery_required");
    h.resendRejects = () => false;
    advance(16); await h.sweep();
    expect(h.resendCalls).toHaveLength(1);
  });

  it("reminder with a network error -> state restored, result outcome_unknown", async () => {
    h.resendRejects = () => "throw";
    const out = await h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, days_until_due: 7 });
    expect(out.results[0].status).toBe("outcome_unknown");
    expect(inv().delivery_status).toBe("sent");
    expect(inv().delivery_attempts).toBe(1);
  });
});
