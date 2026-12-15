// send-invoices "overdue reminder" mode: the three follow-ups on PR #1447.
//
// Same harness as overdueReminder.test.ts: the REAL handler on the in-memory
// FakeDb with a STUBBED fetch, so no email can leave this test.
//
//   Proof 1. An invoice with no resend_id is refused (portal / by hand / never sent),
//            nothing sent, nothing written; one WITH a resend_id still sends.
//   Proof 2. The log write fails after Resend accepted the email: a second
//            same-Pacific-day reminder does NOT send again, and the caller is told.
//   Proof 3. The restore of the delivery fields fails: retried once; if it still
//            fails the result carries restore_error.
//
// LIMITS (honest): FakeDb is one JS thread, not Postgres. It does not prove real
// row locking, real Resend replay, a killed request, or the whole database being
// down. See the header of _shared/overdueReminder.ts for what the second signal
// relies on.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

import { makeHarness, invoice, Harness, SVC } from "../../_shared/__tests__/helpers/edgeHarness.ts";
import { unloggedAlertKey, unloggedMarker } from "../../_shared/overdueReminder.ts";

const NOON_PT = new Date("2026-12-09T20:00:00.000Z"); // Wed 2026-12-09, 12:00 PT
const TODAY_PT = "2026-12-09";
const DELIVERY_FIELDS = ["delivery_status", "delivery_attempts", "last_delivery_attempted_at", "delivered_at", "resend_id"];
const NOT_EMAILED_MSG = "Invoice LLC0005-INV-2026-0099 was delivered by portal or by hand, not by email, so it can't get an email reminder here. Follow up through the portal or by phone.";

let h: Harness;
const inv1 = () => h.db.tables.accounting_invoice.find((r) => r.id === "inv-1")!;
const delivery = (r: Record<string, any>) => Object.fromEntries(DELIVERY_FIELDS.map((f) => [f, r[f]]));
const logRows = () => (h.db.tables.invoice_delivery_log ?? []).filter((r) => r.invoice_id === "inv-1");
const alerts = () => (h.db.tables.system_alert ?? []);
const overdue = (over: Record<string, any> = {}) =>
  h.callSendInvoices({ invoice_id: "inv-1", reminder: true, overdue_reminder: true, require_prior_send: true, ...over });
const overdueList = () => h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, overdue_reminder: true });
const rawSend = async (body: Record<string, any>) => {
  const resp = await h.sendInvoices(new Request("http://edge/send-invoices", {
    method: "POST", headers: { Authorization: `Bearer ${SVC}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
  return { status: resp.status, body: await resp.json() };
};
const setSandbox = (on: boolean) => { h.db.tables.app_config = [{ key: "email_sandbox", value: on ? "on" : "off" }, ...h.db.tables.app_config.filter((r) => r.key !== "email_sandbox")]; };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOON_PT);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h = await makeHarness(() => import("../index.ts"), () => import("../../send-collections-reminders/index.ts"));
  h.db.tables.accounting_invoice = [invoice()];
  h.db.tables.invoice_delivery_log = [];
  h.db.tables.system_alert = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ── Proof 1: resend_id is the only "was it emailed" test in this mode ────────
describe("proof 1: an invoice with no resend_id is refused in overdue mode", () => {
  const noEmail: Array<[string, Record<string, any>]> = [
    ["portal_uploaded", { delivery_status: "portal_uploaded", delivered_at: "2026-09-30T19:12:07.277Z" }],
    ["manual_delivered", { delivery_status: "manual_delivered", delivered_at: "2026-09-30T19:12:07.277Z" }],
    ["delivered_at only (status says sent)", { delivery_status: "sent", delivered_at: "2026-09-30T19:12:07.277Z" }],
  ];
  for (const [label, patch] of noEmail) {
    it(`${label}: refused 'not_emailed' with the plain reason; nothing sent, nothing written`, async () => {
      Object.assign(inv1(), { resend_id: null, ...patch });
      const before = structuredClone(inv1());
      const out = await overdueList();
      expect(out.sent).toBe(0);
      expect(out.results[0]).toMatchObject({ status: "refused", code: "not_emailed", error: NOT_EMAILED_MSG });
      expect(h.resendCalls).toHaveLength(0);
      expect(h.delivered).toHaveLength(0);
      expect(inv1()).toEqual(before);
      expect(logRows()).toHaveLength(0);
      expect(alerts()).toHaveLength(0);
    });
  }

  const neverEmailed: Array<[string, Record<string, any>]> = [
    ["not_sent", { delivery_status: "not_sent", delivered_at: null }],
    ["failed", { delivery_status: "failed", delivered_at: null }],
  ];
  for (const [label, patch] of neverEmailed) {
    it(`${label} (no resend_id, no delivered_at): refused 'never_sent'; nothing sent, nothing written`, async () => {
      Object.assign(inv1(), { resend_id: null, ...patch });
      const before = structuredClone(inv1());
      const out = await overdueList();
      expect(out.results[0]).toMatchObject({ status: "refused", code: "never_sent" });
      expect(out.results[0].error).toMatch(/has never been sent/);
      expect(h.resendCalls).toHaveLength(0);
      expect(inv1()).toEqual(before);
      expect(logRows()).toHaveLength(0);
    });
  }

  it("the single-invoice path with require_prior_send keeps the shared 422 for a never-sent invoice (that rule is unchanged)", async () => {
    Object.assign(inv1(), { delivery_status: "queued", resend_id: null, delivered_at: null, delivery_attempts: 0 });
    const before = structuredClone(inv1());
    const { status, body } = await rawSend({ invoice_id: "inv-1", reminder: true, overdue_reminder: true, require_prior_send: true });
    expect(status).toBe(422);
    expect(body.error).toMatch(/has never been sent, so there is nothing to resend/);
    expect(h.resendCalls).toHaveLength(0);
    expect(inv1()).toEqual(before);
  });

  it("CONTROL: the same portal-delivered invoice WITH a resend_id still sends, and its fields are restored exactly", async () => {
    Object.assign(inv1(), { delivery_status: "portal_uploaded", delivered_at: "2026-09-30T19:12:07.277Z", resend_id: "re_original" });
    const before = delivery(inv1());
    const out = await overdueList();
    expect(out.results[0].status).toBe("sent");
    expect(h.resendCalls).toHaveLength(1);
    expect(delivery(inv1())).toEqual(before);
  });
});

// ── Approved wording: the phone number is in the email actually sent ─────────
describe("approved wording (Troy, 2026-12-10)", () => {
  it("the email body that reaches Resend carries the approved sentence and the phone number", async () => {
    const out = await overdue();
    expect(out.results[0].status).toBe("sent");
    const html: string = h.resendCalls[0].html;
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(html).toContain("916-538-6066");
    expect(text).toContain("If you have already sent payment, thank you. Please contact us at 916-538-6066 so we can apply it.");
    expect(text).toContain("was due on");
    expect(text).toContain("35 days past due");
    expect(h.resendCalls[0].subject).toBe("Overdue reminder: invoice LLC0005-INV-2026-0099 for " + h.resendCalls[0].subject.split(" for ")[1]);
  });
});

// ── Proof 2: log write fails after Resend accepted the email ─────────────────
describe("proof 2: the delivery-log write fails after Resend accepted the email", () => {
  it("a second reminder the same Pacific day is NOT sent; the first caller is told it was not recorded", async () => {
    h.resendIdempotency = false; // so only OUR guard can stop a second email
    h.db.fail({ table: "invoice_delivery_log", op: "insert", times: 2, message: "log boom" });
    const before = delivery(inv1());

    const first = await overdue();
    expect(first.results[0]).toMatchObject({ status: "sent", unlogged: true, guard_signal: "alert" });
    expect(h.delivered).toHaveLength(1);
    expect(logRows()).toHaveLength(0);
    expect(delivery(inv1())).toEqual(before); // restore still ran
    const a = alerts().filter((r) => r.context_key === unloggedAlertKey("inv-1", TODAY_PT));
    expect(a).toHaveLength(1);

    const second = await overdue();
    expect(second.sent).toBe(0);
    expect(second.results[0]).toMatchObject({ status: "refused", code: "sent_today_not_recorded" });
    expect(h.resendCalls).toHaveLength(1);
    expect(h.delivered).toHaveLength(1);
    expect(delivery(inv1())).toEqual(before);
  });

  it("a single log failure is retried: the row is written and the normal guard is used (no alert)", async () => {
    h.db.fail({ table: "invoice_delivery_log", op: "insert", times: 1, message: "log blip" });
    const out = await overdue();
    expect(out.results[0].status).toBe("sent");
    expect(out.results[0].unlogged).toBeUndefined();
    expect(logRows()).toHaveLength(1);
    expect(alerts()).toHaveLength(0);
    expect((await overdue()).results[0]).toMatchObject({ status: "refused", code: "already_sent_today" });
  });

  it("if the alert insert ALSO fails, the marker goes onto the invoice row and a second reminder is still refused", async () => {
    h.resendIdempotency = false;
    h.db.fail({ table: "invoice_delivery_log", op: "insert", times: 2, message: "log boom" });
    h.db.fail({ table: "system_alert", op: "insert", times: 5, message: "alert boom" });
    const before = delivery(inv1());

    const first = await overdue();
    expect(first.results[0]).toMatchObject({ status: "sent", unlogged: true, guard_signal: "invoice_marker" });
    expect(alerts()).toHaveLength(0);
    expect(inv1().last_delivery_error).toBe(unloggedMarker(TODAY_PT, h.delivered[0] ? first.results[0].resend_id : ""));
    expect(delivery(inv1())).toEqual(before);

    const second = await overdue();
    expect(second.results[0]).toMatchObject({ status: "refused", code: "sent_today_not_recorded" });
    expect(h.resendCalls).toHaveLength(1);
  });

  it("an UNKNOWN Resend outcome plus a failed log write is also remembered for the day", async () => {
    h.resendIdempotency = false;
    h.resendReply = () => "throw";
    h.db.fail({ table: "invoice_delivery_log", op: "insert", times: 2, message: "log boom" });
    const first = await overdue();
    expect(first.results[0]).toMatchObject({ status: "outcome_unknown", unlogged: true });
    expect(alerts().length).toBeGreaterThanOrEqual(1);
    h.resendReply = () => null;
    const second = await overdue();
    expect(second.results[0].status).toBe("refused");
    expect(["sent_today_not_recorded", "possibly_sent_today"]).toContain(second.results[0].code);
    expect(h.resendCalls).toHaveLength(1);
  });

  it("the next Pacific day is allowed again", async () => {
    h.resendIdempotency = false;
    h.db.fail({ table: "invoice_delivery_log", op: "insert", times: 2, message: "log boom" });
    await overdue();
    vi.setSystemTime(new Date("2026-12-10T20:00:00.000Z"));
    const next = await overdue();
    expect(next.results[0].status).toBe("sent");
    expect(h.resendCalls).toHaveLength(2);
  });

  it("fails closed: if the same-day signal cannot be read, nothing is sent and the row is restored", async () => {
    const before = delivery(inv1());
    h.db.fail({ table: "system_alert", op: "select", message: "alert read boom" });
    const out = await overdue();
    expect(out.results[0]).toMatchObject({ status: "refused", code: "log_unreadable" });
    expect(h.resendCalls).toHaveLength(0);
    expect(delivery(inv1())).toEqual(before);
  });

  it("sandbox sends need no signal: a failed log write in sandbox raises no alert and does not block a real reminder", async () => {
    setSandbox(true);
    h.db.fail({ table: "invoice_delivery_log", op: "insert", times: 2, message: "log boom" });
    const first = await overdue();
    expect(first.results[0].status).toBe("sent");
    expect(alerts()).toHaveLength(0);
    setSandbox(false);
    const real = await overdue();
    expect(real.results[0].status).toBe("sent");
  });
});

// ── Proof 3: the restore fails ───────────────────────────────────────────────
describe("proof 3: the restore of the delivery fields fails", () => {
  const restoreFault = (times: number) =>
    h.db.fail({ table: "accounting_invoice", op: "update", match: (p: any) => p.delivery_status === "sent", times, message: "restore boom" });

  it("one failure is retried once and succeeds: fields identical, no restore_error, no warning", async () => {
    const before = delivery(inv1());
    restoreFault(1);
    const out = await overdue();
    expect(out.results[0].status).toBe("sent");
    expect(out.results[0].restore_error).toBeUndefined();
    expect(delivery(inv1())).toEqual(before);
  });

  it("two failures: the result carries restore_error, the row is left in 'sending', and the email is still counted as sent", async () => {
    restoreFault(2);
    const out = await overdue();
    expect(out.results[0].status).toBe("sent");
    expect(out.results[0].restore_error).toMatch(/restore boom/);
    expect(inv1().delivery_status).toBe("sending");
    expect(h.delivered).toHaveLength(1);
    // The row is stuck in 'sending', so the claim skips a second request, and the
    // same-day log row exists as well: no second email today either way.
    expect(logRows()).toHaveLength(1);
    const again = await overdue();
    expect(again.sent).toBe(0);
    expect(again.results[0].status).toBe("skipped_already_claimed");
    expect(h.resendCalls).toHaveLength(1);
  });

  it("a restore that fails on a request that threw is reported on the single failed entry", async () => {
    h.resendReply = () => "throw";
    restoreFault(2);
    const out = await overdue();
    expect(out.results).toHaveLength(1);
    expect(out.results[0].status).toBe("outcome_unknown");
    expect(out.results[0].restore_error).toMatch(/restore boom/);
  });
});
