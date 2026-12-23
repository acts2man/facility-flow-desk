// Build 2: the auto-send kill switch (app_config invoice_auto_send_paused), the sweep's caller_source label, the delivery-log
// `kind`, and the failed-reminder case against the real send-invoices handler (v101 plus these changes).
//
// Real handlers on FakeDb (it does NOT model concurrency; the database trigger that flips the switch is proven separately in
// supabase/tests/invoice_auto_send_kill_switch/).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

import { makeHarness, invoice, Harness } from "../../_shared/__tests__/helpers/edgeHarness.ts";

const T0 = new Date("2026-12-14T16:20:00.000Z");
const FIELDS = ["delivery_status", "delivery_attempts", "last_delivery_attempted_at", "delivered_at", "resend_id"] as const;

let h: Harness;
let mode: boolean | "throw" | "badjson";

const inv1 = () => h.db.tables.accounting_invoice.find((r) => r.id === "inv-1")!;
const snap = () => Object.fromEntries(FIELDS.map((f) => [f, inv1()[f]]));
const logRows = () => (h.db.tables.invoice_delivery_log ?? []).filter((r) => r.invoice_id === "inv-1");
const setSwitch = (value: string | null) => {
  h.db.tables.app_config = h.db.tables.app_config.filter((r) => r.key !== "invoice_auto_send_paused");
  if (value !== null) h.db.tables.app_config.push({ key: "invoice_auto_send_paused", value });
};
const queuedDue = () => Object.assign(inv1(), { delivery_status: "queued", scheduled_send_at: "2026-12-14T16:00:00.000Z", delivered_at: null, resend_id: null });
const reminder = () => h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, days_until_due: 7 });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h = await makeHarness(() => import("../index.ts"), () => import("../../send-collections-reminders/index.ts"));
  h.db.tables.accounting_invoice = [invoice()];
  mode = false;
  h.resendRejects = () => mode;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("failed reminder against send-invoices (the four state fields do not move)", () => {
  it("a successful reminder leaves delivery_status, delivery_attempts, last_delivery_attempted_at, delivered_at unchanged and not 'sending'", async () => {
    const before = snap();
    const out = await reminder();
    expect(out.results[0]).toMatchObject({ status: "sent", reminder: true });
    expect(snap()).toEqual(before);
    expect(inv1().delivery_status).not.toBe("sending");
  });

  it.each([
    ["Resend answers 429", true],
    ["the network drops", "throw"],
    ["Resend answers 200 with a non-JSON body (outcome unknown)", "badjson"],
  ] as const)("a FAILED reminder (%s) leaves the same fields unchanged, none in 'sending', and the sweep later selects nothing", async (_label, m) => {
    mode = m;
    const before = snap();
    const out = await reminder();
    expect(["failed", "outcome_unknown"]).toContain(out.results[0].status);
    expect(snap()).toEqual(before);
    expect(inv1().delivery_status).toBe("sent");
    expect(inv1().last_delivery_error ?? null).toBeNull();
    // a failed reminder is logged with an error and no resend_id: it can never count as an accepted send
    const rows = logRows();
    if (m !== "badjson") expect(rows.every((r) => r.resend_id == null && r.error)).toBe(true);
    // the sweep, after the 15-minute stale window and with the switch off, still has nothing to do
    vi.setSystemTime(new Date(T0.getTime() + 16 * 60 * 1000));
    mode = false;
    const calls = h.resendCalls.length;
    const sweep = await h.sweep();
    expect(sweep.note).toBe("nothing to send");
    expect(h.resendCalls.length).toBe(calls);
  });
});

describe("kill switch: the blanket sweep", () => {
  it("switch 'true': nothing is read and nothing is sent, even with sandbox on", async () => {
    queuedDue();
    setSwitch("true");
    const sel = h.db.selectsOn("accounting_invoice").length;
    const out = await h.sweep();
    expect(out).toMatchObject({ ok: true, skipped: "auto_send_paused", reason: "switch_on", sent: 0 });
    expect(h.db.selectsOn("accounting_invoice").length).toBe(sel); // no invoice was even read
    expect(h.resendCalls).toHaveLength(0);
    expect(inv1().delivery_status).toBe("queued");
    h.db.tables.app_config.find((r) => r.key === "email_sandbox")!.value = "on";
    expect((await h.sweep()).skipped).toBe("auto_send_paused");
  });

  it("switch 'false': the sweep sends exactly as before and labels the log row 'sweep' with kind 'invoice'", async () => {
    queuedDue();
    const out = await h.sweep();
    expect(out.sent).toBe(1);
    expect(h.resendCalls).toHaveLength(1);
    expect(logRows()).toHaveLength(1);
    expect(logRows()[0]).toMatchObject({ caller_source: "sweep", kind: "invoice" });
  });

  it.each([
    ["the row is missing (migration not applied)", null, "switch_missing"],
    ["the value is not 'true' or 'false'", "maybe", "switch_unrecognised"],
  ] as const)("FAILS CLOSED when %s", async (_l, value, reason) => {
    queuedDue();
    setSwitch(value);
    const out = await h.sweep();
    expect(out).toMatchObject({ skipped: "auto_send_paused", reason });
    expect(h.resendCalls).toHaveLength(0);
  });

  it("FAILS CLOSED when the switch cannot be read", async () => {
    queuedDue();
    // every app_config read fails (the late-fee date and the sandbox flag are read too; the switch must still fail closed)
    h.db.fail({ table: "app_config", op: "select", message: "boom", times: 50 });
    const out = await h.sweep();
    expect(out).toMatchObject({ skipped: "auto_send_paused" });
    expect(["switch_unreadable"]).toContain(out.reason);
    expect(h.resendCalls).toHaveLength(0);
  });

  it("an explicit send by id (a person's Send Now) is NOT blocked by the switch", async () => {
    queuedDue();
    setSwitch("true");
    const out = await h.callSendInvoices({ invoice_ids: ["inv-1"] });
    expect(out.results[0].status).toBe("sent");
    expect(h.resendCalls).toHaveLength(1);
  });
});

describe("kill switch: automatic reminders", () => {
  it("send-invoices refuses an automatic (service-role) reminder while paused, and sends it when not paused", async () => {
    setSwitch("true");
    const out = await reminder();
    expect(out).toMatchObject({ skipped: "auto_send_paused", reminder: true });
    expect(h.resendCalls).toHaveLength(0);
    setSwitch("false");
    expect((await reminder()).results[0].status).toBe("sent");
  });

  it("send-collections-reminders: a real automatic run claims and sends nothing while paused; a dry run still answers", async () => {
    setSwitch("true");
    Object.assign(inv1(), { due_date: "2026-12-21", delivery_status: "sent" });
    const out = await h.callCollections({ dry_run: false, trigger: "auto", work_date: "2026-12-14" });
    expect(out).toMatchObject({ ok: true, skipped: "auto_send_paused" });
    expect(h.db.tables.collections_reminder_log).toHaveLength(0);
    expect(h.resendCalls).toHaveLength(0);
    const dry = await h.callCollections({ dry_run: true, trigger: "auto", work_date: "2026-12-14" });
    expect(dry.skipped).toBeUndefined();
  });

  it("send-collections-reminders: a real run started by a signed-in PERSON is stopped too while paused, and claims nothing", async () => {
    // send-collections-reminders sends through send-invoices with the service key, which send-invoices refuses while paused.
    // Letting the person's batch go on only left 'claimed' rows and "outcome unknown" alerts (review of #1498).
    setSwitch("true");
    // A login the caller gate accepts (active, one allowed role row), so the run reaches the kill switch.
    (h.db as any).auth = { getUser: async () => ({ data: { user: { id: "u-acct", email: "accounting@example.com" } }, error: null }) };
    h.db.tables.user_profile = [...(h.db.tables.user_profile ?? []), { id: "u-acct", email: "accounting@example.com", is_active: true }];
    h.db.tables.functional_assignment = [...(h.db.tables.functional_assignment ?? []), { user_email: "accounting@example.com", assigned_role: "accounting_manager" }];
    Object.assign(inv1(), { due_date: "2026-12-21", delivery_status: "sent" });
    const res = await h.collections(new Request("http://edge/fn", {
      method: "POST",
      headers: { Authorization: "Bearer some-user-jwt", "Content-Type": "application/json" },
      body: JSON.stringify({ dry_run: false, trigger: "manual", work_date: "2026-12-14" }),
    }));
    const out = await res.json();
    expect(out).toMatchObject({ ok: true, skipped: "auto_send_paused", sent: 0 });
    expect(out.note).toMatch(/paused/);
    expect(h.db.tables.collections_reminder_log ?? []).toHaveLength(0);
    expect((h.db.tables.system_alert ?? []).filter((a: any) => a.alert_type === "reminder_outcome_unknown")).toHaveLength(0);
    expect(h.resendCalls).toHaveLength(0);
  });

  it("send-collections-reminders: if sending is paused between its check and the send, it releases its claims and raises no 'outcome unknown' alert", async () => {
    // Switch reads 'false' for the collections check, then 'true' when send-invoices reads it.
    h.db.tables.app_config = h.db.tables.app_config.filter((r) => r.key !== "invoice_auto_send_paused");
    let reads = 0;
    const row: any = { key: "invoice_auto_send_paused" };
    Object.defineProperty(row, "value", { enumerable: true, get: () => (reads++ === 0 ? "false" : "true") });
    h.db.tables.app_config.push(row);
    Object.assign(inv1(), { due_date: "2026-12-21", delivery_status: "sent" });
    const out = await h.callCollections({ dry_run: false, trigger: "auto", work_date: "2026-12-14" });
    expect(out).toMatchObject({ ok: true, skipped: "auto_send_paused", sent: 0 });
    expect(h.resendCalls).toHaveLength(0);
    const rows = h.db.tables.collections_reminder_log;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r: any) => r.status === "skipped_paused")).toBe(true);
    expect((h.db.tables.system_alert ?? []).filter((a: any) => a.alert_type === "reminder_outcome_unknown")).toHaveLength(0);
  });

  it("send-collections-reminders FAILS CLOSED when the switch row is missing", async () => {
    setSwitch(null);
    const out = await h.callCollections({ dry_run: false, trigger: "auto", work_date: "2026-12-14" });
    expect(out).toMatchObject({ skipped: "auto_send_paused", reason: "switch_missing" });
  });

  it("with the switch off the reminder run is unchanged: it claims, sends one email, and logs kind 'reminder' / caller_source 'system_cron'", async () => {
    Object.assign(inv1(), { due_date: "2026-12-21", delivery_status: "sent" });
    const out = await h.callCollections({ dry_run: false, trigger: "auto", work_date: "2026-12-14" });
    expect(out.skipped).toBeUndefined();
    expect(h.resendCalls).toHaveLength(1);
    expect(logRows()).toHaveLength(1);
    expect(logRows()[0]).toMatchObject({ caller_source: "system_cron", kind: "reminder" });
  });
});

describe("delivery log kind", () => {
  it("a past-due notice is logged as 'past_due'", async () => {
    inv1().pending_past_due_notice = true;
    Object.assign(inv1(), { delivery_status: "queued", delivered_at: null, resend_id: null });
    await h.callSendInvoices({ invoice_ids: ["inv-1"] });
    expect(logRows()[0].kind).toBe("past_due");
  });

  it("if the kind column does not exist yet, the log row is still written (without kind)", async () => {
    queuedDue();
    h.db.fail({ table: "invoice_delivery_log", op: "insert", message: 'column "kind" of relation "invoice_delivery_log" does not exist', match: (rows: any) => (Array.isArray(rows) ? rows : [rows]).some((r: any) => "kind" in r) });
    const out = await h.sweep();
    expect(out.sent).toBe(1);
    expect(logRows()).toHaveLength(1);
    expect("kind" in logRows()[0]).toBe(false);
    expect(logRows()[0].caller_source).toBe("sweep");
  });
});

describe("the sweep never emails a voided or deleted invoice (2026-12-22)", () => {
  it.each([
    ["status void", { status: "void" }],
    ["soft-deleted", { is_soft_deleted: true }],
  ] as const)("a queued, due invoice that is %s is not selected", async (_label, extra) => {
    setSwitch("false");
    Object.assign(queuedDue(), extra);
    const sweep = await h.sweep();
    expect(sweep.note).toBe("nothing to send");
    expect(h.resendCalls.length).toBe(0);
    expect(inv1().delivery_status).toBe("queued");
  });

  it("an ordinary queued, due invoice (is_soft_deleted null) is still sent once", async () => {
    setSwitch("false");
    Object.assign(queuedDue(), { status: "open", is_soft_deleted: null });
    await h.sweep();
    expect(h.resendCalls.length).toBe(1);
    expect(inv1().delivery_status).toBe("sent");
  });
});
