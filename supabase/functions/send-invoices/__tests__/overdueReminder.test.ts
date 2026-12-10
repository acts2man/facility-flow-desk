// send-invoices "overdue reminder" mode (overdue_reminder:true).
//
// Runs the REAL handler (../index.ts) on the in-memory FakeDb with a STUBBED
// fetch (see _shared/__tests__/helpers/edgeHarness.ts): Resend, the PDF render
// and Stripe are all fakes, so no email can leave this test, whatever
// app_config.email_sandbox says in the fake.
//
// Pinned here:
//   1. a past-due, already-emailed invoice is reminded (to bookkeeping in
//      sandbox, to the payer + bookkeeping bcc otherwise) with overdue wording,
//      and its five delivery fields are identical before and after;
//   2. no "due in N days" and no late-fee sentence, whatever the caller sends;
//   3. not past due / no balance / not open / paid / void / deleted / voided /
//      a past-due notice waiting are refused with a plain reason, nothing sent,
//      nothing written;
//   4. a never-emailed invoice is still refused (the 422 is unchanged);
//   5. a second overdue reminder on the same PACIFIC day is refused, nothing
//      sent, and the next Pacific day is allowed;
//   6. bad requests (no reminder flag, no explicit id) are 400 and send nothing.
//
// LIMITS (honest): FakeDb runs every call to completion in one JS thread. The
// interleaving test below mixes two requests at their await points; it is NOT
// real concurrent execution, row locking or Postgres isolation. Resend's real
// idempotency behaviour is not modelled beyond the harness's stated assumption.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

import { makeHarness, invoice, Harness, SVC } from "../../_shared/__tests__/helpers/edgeHarness.ts";
import {
  daysPastDue, overdueReminderEligibility, overdueReminderCopy, sameDayBlocker, OVERDUE_REFUSAL_CODES,
} from "../../_shared/overdueReminder.ts";

// 12:00 noon Pacific (PST, UTC-8) on Wed 2026-12-09. Default invoice due 2026-11-04 => 35 days past due.
const NOON_PT = new Date("2026-12-09T20:00:00.000Z");
const BOOKKEEPING = ["ninaj1984@gmail.com", "reputationanalysts@gmail.com"];
const DELIVERY_FIELDS = ["delivery_status", "delivery_attempts", "last_delivery_attempted_at", "delivered_at", "resend_id"];

let h: Harness;
const inv1 = () => h.db.tables.accounting_invoice.find((r) => r.id === "inv-1")!;
const delivery = (r: Record<string, any>) => Object.fromEntries(DELIVERY_FIELDS.map((f) => [f, r[f]]));
const logRows = (id = "inv-1") => (h.db.tables.invoice_delivery_log ?? []).filter((r) => r.invoice_id === id);
const setSandbox = (on: boolean) => { h.db.tables.app_config = [{ key: "email_sandbox", value: on ? "on" : "off" }, ...h.db.tables.app_config.filter((r) => r.key !== "email_sandbox")]; };

// Exactly the body src/lib/overdueReminder.js builds.
const overdueBody = (over: Record<string, any> = {}) =>
  ({ invoice_id: "inv-1", reminder: true, overdue_reminder: true, require_prior_send: true, ...over });
const overdue = (over: Record<string, any> = {}) => h.callSendInvoices(overdueBody(over));

const rawSend = async (body: Record<string, any>) => {
  const resp = await h.sendInvoices(new Request("http://edge/send-invoices", {
    method: "POST", headers: { Authorization: `Bearer ${SVC}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
  return { status: resp.status, body: await resp.json() };
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOON_PT);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h = await makeHarness(() => import("../index.ts"), () => import("../../send-collections-reminders/index.ts"));
  h.db.tables.accounting_invoice = [invoice()];
  h.db.tables.invoice_delivery_log = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ── 1. The send itself ───────────────────────────────────────────────────────
describe("overdue reminder: a past-due, already-emailed invoice", () => {
  it("sandbox ON: sends to bookkeeping with overdue wording; the five delivery fields are identical before and after", async () => {
    setSandbox(true);
    const before = delivery(inv1());
    expect(before).toEqual({
      delivery_status: "sent", delivery_attempts: 1,
      last_delivery_attempted_at: "2026-10-01T16:59:00.000Z", delivered_at: "2026-10-01T17:00:00.000Z", resend_id: "re_original",
    });

    const out = await overdue();
    expect(out.ok).toBe(true);
    expect(out.sent).toBe(1);
    expect(out.results[0]).toMatchObject({ status: "sent", reminder: true, overdue_reminder: true, days_past_due: 35 });

    expect(h.resendCalls).toHaveLength(1);
    const mail = h.resendCalls[0];
    expect(mail.to).toEqual(BOOKKEEPING);
    expect(mail.bcc).toBeUndefined();
    expect(mail.subject).toBe("[SANDBOX] Overdue reminder: invoice LLC0005-INV-2026-0099 for Pat Doe");
    expect(mail.html).toContain("was due on 11/04/2026 and is now <b>35 days past due</b>");
    expect(mail.html).toContain("If you have already sent payment, thank you. Please contact us at 916-538-6066 so we can apply it.");
    expect(mail.html).toContain("Pay Online"); // the pay link is unchanged
    expect(mail.attachments).toHaveLength(1);
    expect(h.resendKeys[0]).toMatch(/^sandbox-[0-9a-f]{64}$/);

    // Delivery state: identical.
    expect(delivery(inv1())).toEqual(before);
    expect(logRows()).toHaveLength(1);
    expect(logRows()[0]).toMatchObject({ resend_id: "re_1", sandbox: true, error: null });

    // 16 minutes later the blanket sweep (sandbox ON skips; turn it OFF to prove it would find nothing).
    setSandbox(false);
    vi.setSystemTime(new Date(NOON_PT.getTime() + 16 * 60 * 1000));
    const sweep = await h.sweep();
    expect(sweep.note).toBe("nothing to send");
    expect(h.resendCalls).toHaveLength(1);
  });

  it("sandbox OFF: goes to the payer with the bookkeeping bcc; delivery fields still identical", async () => {
    setSandbox(false);
    const before = delivery(inv1());
    const out = await overdue();
    expect(out.results[0]).toMatchObject({ status: "sent", overdue_reminder: true });
    const mail = h.resendCalls[0];
    expect(mail.to).toEqual(["payer@example.com"]);
    expect(mail.bcc).toEqual(BOOKKEEPING);
    expect(mail.subject).toBe("Overdue reminder: invoice LLC0005-INV-2026-0099 for Pat Doe");
    expect(delivery(inv1())).toEqual(before);
    expect(h.resendKeys[0]).toMatch(/^real-[0-9a-f]{64}$/);
  });

  it("one day past due says '1 day', not '1 days'", async () => {
    inv1().due_date = "2026-12-08";
    await overdue();
    expect(h.resendCalls[0].html).toContain("<b>1 day past due</b>");
    expect(h.resendCalls[0].html).not.toMatch(/1 days/);
  });

  it("an invoice with a resend_id is reminded whatever its status says (here portal_uploaded after an earlier email), and restored exactly", async () => {
    Object.assign(inv1(), { delivery_status: "portal_uploaded", resend_id: "re_original", delivered_at: "2026-09-30T19:12:07.277Z", delivery_attempts: null, last_delivery_attempted_at: null });
    const before = delivery(inv1());
    const out = await overdue();
    expect(out.results[0].status).toBe("sent");
    expect(delivery(inv1())).toEqual(before);
  });

  // Troy, 2026-12-10: "was it emailed" is resend_id ONLY in this mode. See
  // overdueFollowups.test.ts for the refusal of an invoice with no resend_id.

  it("restores whatever status the invoice had (manual_delivered, attempts 3)", async () => {
    Object.assign(inv1(), { delivery_status: "manual_delivered", delivery_attempts: 3 });
    const before = delivery(inv1());
    await overdue();
    expect(delivery(inv1())).toEqual(before);
  });

  it("a FAILED send restores the delivery fields too, writes no 'failed', and can be retried the same day", async () => {
    h.resendRejects = () => true;
    const before = delivery(inv1());
    const out = await overdue();
    expect(out.results[0].status).toBe("failed");
    expect(delivery(inv1())).toEqual(before);
    expect(inv1().last_delivery_error ?? null).toBeNull();
    expect(logRows()).toHaveLength(1);
    expect(logRows()[0].error).toMatch(/Too many requests/);

    // A definite failure is not "an email went out today": a retry is allowed.
    h.resendRejects = () => false;
    const retry = await overdue();
    expect(retry.results[0].status).toBe("sent");
    expect(delivery(inv1())).toEqual(before);
  });
});

// ── 2. Wording ───────────────────────────────────────────────────────────────
describe("overdue reminder: wording", () => {
  const configureLateFee = () => {
    Object.assign(h.db.tables.billing_profile[0], { late_fee_enabled: true, late_fee_amount: 25, grace_period_days: 5 });
    h.db.tables.app_config.push({ key: "late_fee_effective_from", value: "2026-01-01" });
  };

  it.each([[undefined], [0], [1], [-3], [7]])("no 'due in N days' and no late-fee sentence, even with a late fee configured and days_until_due=%s", async (rung) => {
    configureLateFee();
    await h.callSendInvoices(overdueBody(rung === undefined ? {} : { days_until_due: rung }));
    expect(h.resendCalls).toHaveLength(1);
    const { subject, html } = h.resendCalls[0];
    for (const text of [subject, html]) {
      expect(text).not.toMatch(/due in -?\d+/i);
      expect(text).not.toMatch(/due (today|tomorrow)/i);
      expect(text).not.toMatch(/-\d+ days?/);
      expect(text).not.toMatch(/late.?fee/i);
      expect(text).not.toMatch(/applies to balances/i);
      expect(text).not.toMatch(/friendly reminder|coming due/i);
    }
    expect(subject).toBe("Overdue reminder: invoice LLC0005-INV-2026-0099 for Pat Doe");
  });

  it("CONTROL: the same late-fee setup DOES put the fee sentence and 'due in' wording into a pre-due reminder (so the test above can fail)", async () => {
    configureLateFee();
    await h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, days_until_due: 0 });
    expect(h.resendCalls[0].html).toMatch(/late fee of \$25\.00 applies to balances/i);
    expect(h.resendCalls[0].html).toMatch(/friendly reminder/);
  });
});

// ── 3. Refusals ──────────────────────────────────────────────────────────────
describe("overdue reminder: refused with a plain reason, nothing sent, nothing written", () => {
  const cases: Array<[string, Record<string, any>, string, RegExp]> = [
    ["due today (Pacific)", { due_date: "2026-12-09" }, "not_past_due", /not past due yet \(due 12\/09\/2026\)/],
    ["due in the future", { due_date: "2026-12-20" }, "not_past_due", /not past due yet/],
    ["no due date", { due_date: null }, "no_due_date", /no due date/],
    ["balance 0", { balance: 0 }, "no_balance", /no balance owing/],
    ["negative balance", { balance: -5 }, "no_balance", /no balance owing/],
    ["balance missing", { balance: null }, "no_balance", /no balance owing/],
    ["status paid", { status: "paid" }, "not_open", /already paid/],
    ["status void", { status: "void" }, "voided", /is void/],
    ["status write_off", { status: "write_off" }, "not_open", /not open \(status: write_off\)/],
    ["status credit_memo", { status: "credit_memo" }, "not_open", /not open \(status: credit_memo\)/],
    ["soft-deleted", { is_soft_deleted: true }, "deleted", /has been deleted/],
    ["voided_at set", { voided_at: "2026-11-20T00:00:00.000Z" }, "voided", /is void/],
    ["a past-due (late fee) notice is waiting", { pending_past_due_notice: true }, "past_due_notice_pending", /past-due notice .* waiting/],
  ];

  it.each(cases)("%s", async (_name, patch, code, reason) => {
    Object.assign(inv1(), patch);
    const before = structuredClone(inv1());
    const out = await overdue();
    expect(out.sent).toBe(0);
    expect(out.results).toHaveLength(1);
    expect(out.results[0]).toMatchObject({ status: "refused", overdue_reminder: true, code });
    expect(out.results[0].error).toMatch(reason);
    expect(h.resendCalls).toHaveLength(0);
    expect(h.renderCalls).toHaveLength(0);
    expect(logRows()).toHaveLength(0);
    expect(inv1()).toEqual(before); // not even the claim columns were touched
    expect(h.db.tables.system_alert).toHaveLength(0);
  });

  it("the Pacific date decides, not the UTC date: at 22:30 PT on 12/08 an invoice due 12/08 is NOT past due (UTC is already 12/09)", async () => {
    vi.setSystemTime(new Date("2026-12-09T06:30:00.000Z"));
    inv1().due_date = "2026-12-08";
    const out = await overdue();
    expect(out.results[0]).toMatchObject({ status: "refused", code: "not_past_due" });
    expect(h.resendCalls).toHaveLength(0);
  });

  it("...and at 00:30 PT on 12/09 the same invoice is 1 day past due and is sent", async () => {
    vi.setSystemTime(new Date("2026-12-09T08:30:00.000Z"));
    inv1().due_date = "2026-12-08";
    const out = await overdue();
    expect(out.results[0]).toMatchObject({ status: "sent", days_past_due: 1 });
  });

  it("a client-supplied day count is never used (days_past_due, days_until_due in the body are ignored)", async () => {
    inv1().due_date = "2026-12-09"; // not past due
    const out = await overdue({ days_past_due: 99, days_until_due: -99 });
    expect(out.results[0]).toMatchObject({ status: "refused", code: "not_past_due" });
    expect(h.resendCalls).toHaveLength(0);
  });

  it("explicit list: only the eligible invoice is sent, the other is refused, per invoice", async () => {
    h.db.tables.accounting_invoice.push(invoice({ id: "inv-2", number: "LLC0005-INV-2026-0100", due_date: "2026-12-20" }));
    const before2 = structuredClone(h.db.tables.accounting_invoice[1]);
    const out = await h.callSendInvoices({ invoice_ids: ["inv-1", "inv-2"], reminder: true, overdue_reminder: true });
    expect(out.sent).toBe(1);
    expect(out.failed).toBe(1);
    expect(out.results.map((r: any) => [r.number, r.status])).toEqual([
      ["LLC0005-INV-2026-0099", "sent"], ["LLC0005-INV-2026-0100", "refused"],
    ]);
    expect(h.resendCalls).toHaveLength(1);
    expect(h.db.tables.accounting_invoice[1]).toEqual(before2);
  });

  it("re-reads balance/status just before the claim: an invoice paid after the request began is refused", async () => {
    // The top-of-request read says open/600; a payment lands before the per-invoice re-read.
    const real = h.db.hooks;
    let flipped = false;
    h.db.hooks = { ...real, beforeUpdate: undefined };
    const origFrom = h.db.from.bind(h.db);
    h.db.from = ((t: string) => {
      const q = origFrom(t);
      if (t === "accounting_invoice" && !flipped) {
        const os = q.select.bind(q);
        (q as any).select = (c?: string) => {
          if (c && c.includes("balance") && c.includes("delivery_attempts")) { Object.assign(inv1(), { balance: 0, status: "paid" }); flipped = true; }
          return os(c);
        };
      }
      return q;
    }) as any;
    const out = await overdue();
    expect(flipped).toBe(true);
    expect(out.results[0]).toMatchObject({ status: "refused", code: "not_open" });
    expect(h.resendCalls).toHaveLength(0);
  });

  it("the re-read asks for every column the eligibility rules read", async () => {
    const selects: string[] = [];
    const origFrom = h.db.from.bind(h.db);
    h.db.from = ((t: string) => {
      const q = origFrom(t);
      if (t === "accounting_invoice") {
        const os = q.select.bind(q);
        (q as any).select = (c?: string) => { selects.push(String(c)); return os(c); };
      }
      return q;
    }) as any;
    await overdue();
    const reread = selects.find((s) => s.includes("delivery_attempts"));
    expect(reread).toBeTruthy();
    const cols = reread!.split(",");
    for (const needed of ["balance", "status", "due_date", "is_soft_deleted", "voided_at", "pending_past_due_notice", "resend_id", "delivered_at",
                          "delivery_status", "delivery_attempts", "last_delivery_attempted_at"]) {
      expect(cols).toContain(needed);
    }
  });
});

// ── 4. Never emailed ─────────────────────────────────────────────────────────
describe("overdue reminder: an invoice that was never emailed is still refused", () => {
  const neverSent = { delivery_status: "queued", delivered_at: null, resend_id: null, delivery_attempts: 0, last_delivery_attempted_at: null };

  it("single invoice + require_prior_send: the existing 422, unchanged wording, nothing written", async () => {
    Object.assign(inv1(), neverSent);
    const before = structuredClone(inv1());
    const { status, body } = await rawSend(overdueBody());
    expect(status).toBe(422);
    expect(body.error).toBe("Invoice LLC0005-INV-2026-0099 has never been sent, so there is nothing to resend. Use Send Now to deliver it for the first time, or upload it to the payer's portal.");
    expect(h.resendCalls).toHaveLength(0);
    expect(inv1()).toEqual(before);
  });

  it("without require_prior_send (explicit list) it is still refused, per invoice", async () => {
    Object.assign(inv1(), neverSent);
    const before = structuredClone(inv1());
    const out = await h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, overdue_reminder: true });
    expect(out.results[0]).toMatchObject({ status: "refused", code: "never_sent" });
    expect(out.results[0].error).toMatch(/never been sent/);
    expect(h.resendCalls).toHaveLength(0);
    expect(inv1()).toEqual(before);
  });
});

// ── 5. One email per invoice per Pacific day ─────────────────────────────────
describe("overdue reminder: same Pacific day", () => {
  it("a second overdue reminder the same day is refused; nothing sent, nothing written, state identical", async () => {
    const before = delivery(inv1());
    expect((await overdue()).results[0].status).toBe("sent");
    const second = await overdue();
    expect(second.sent).toBe(0);
    expect(second.results[0]).toMatchObject({ status: "refused", code: "already_sent_today" });
    expect(second.results[0].error).toMatch(/already went out today/);
    expect(h.resendCalls).toHaveLength(1);
    expect(h.delivered).toHaveLength(1);
    expect(logRows()).toHaveLength(1);
    expect(delivery(inv1())).toEqual(before);
  });

  it("the refusal leaves the invoice exactly as the reminder left it, and the sweep still selects nothing", async () => {
    await overdue();
    const afterFirst = structuredClone(inv1());
    await overdue();
    expect(inv1()).toEqual(afterFirst);
    vi.setSystemTime(new Date(NOON_PT.getTime() + 16 * 60 * 1000));
    expect((await h.sweep()).note).toBe("nothing to send");
  });

  it("the next Pacific day is allowed (new idempotency key too)", async () => {
    await overdue();
    vi.setSystemTime(new Date("2026-12-10T20:00:00.000Z"));
    const next = await overdue();
    expect(next.results[0]).toMatchObject({ status: "sent", days_past_due: 36 });
    expect(h.resendCalls).toHaveLength(2);
    expect(h.resendKeys[0]).not.toBe(h.resendKeys[1]);
  });

  it("the day is the PACIFIC day: 23:30 PT then 00:30 PT (same UTC date) are two days", async () => {
    vi.setSystemTime(new Date("2026-12-09T07:30:00.000Z")); // Dec 8, 23:30 PST
    expect((await overdue()).results[0].status).toBe("sent");
    vi.setSystemTime(new Date("2026-12-09T08:30:00.000Z")); // Dec 9, 00:30 PST
    expect((await overdue()).results[0].status).toBe("sent");
    expect(h.resendCalls).toHaveLength(2);
  });

  it("...and 12:00 PT then 21:00 PT (different UTC dates) are ONE day, so the second is refused", async () => {
    expect((await overdue()).results[0].status).toBe("sent");
    vi.setSystemTime(new Date("2026-12-10T05:00:00.000Z")); // Dec 9, 21:00 PST
    expect((await overdue()).results[0]).toMatchObject({ status: "refused", code: "already_sent_today" });
    expect(h.resendCalls).toHaveLength(1);
  });

  it("sandbox and real are kept apart: a sandbox copy to bookkeeping does not block the real reminder", async () => {
    setSandbox(true);
    expect((await overdue()).results[0].status).toBe("sent");
    setSandbox(false);
    expect((await overdue()).results[0].status).toBe("sent");
    expect(h.resendCalls.map((c) => c.to)).toEqual([BOOKKEEPING, ["payer@example.com"]]);
    // ...but a second REAL one is refused.
    expect((await overdue()).results[0]).toMatchObject({ status: "refused", code: "already_sent_today" });
  });

  it("any accepted email for the invoice today blocks it (the log cannot tell a reminder from an invoice), another invoice's does not", async () => {
    setSandbox(false);
    h.db.tables.invoice_delivery_log = [
      { invoice_id: "inv-OTHER", resend_id: "re_x", error: null, sandbox: false, sent_at: NOON_PT.toISOString() },
      { invoice_id: "inv-1", resend_id: "re_y", error: null, sandbox: false, sent_at: "2026-12-08T20:00:00.000Z" }, // yesterday
    ];
    expect((await overdue()).results[0].status).toBe("sent");

    vi.setSystemTime(new Date("2026-12-10T20:00:00.000Z"));
    h.db.tables.invoice_delivery_log = [{ invoice_id: "inv-1", resend_id: "re_z", error: null, sandbox: false, sent_at: "2026-12-10T15:00:00.000Z" }];
    expect((await overdue()).results[0]).toMatchObject({ status: "refused", code: "already_sent_today" });
  });

  it("an earlier send today whose outcome is UNKNOWN blocks another (it may have gone out)", async () => {
    h.resendReply = () => "throw";
    const first = await overdue();
    expect(first.results[0]).toMatchObject({ status: "outcome_unknown", reminder: true });
    h.resendReply = () => null;
    const second = await overdue();
    expect(second.results[0]).toMatchObject({ status: "refused", code: "possibly_sent_today" });
    expect(h.resendCalls).toHaveLength(1);
  });

  it("fails closed: if the delivery log cannot be read, nothing is sent and the state is restored", async () => {
    const before = delivery(inv1());
    h.db.fail({ table: "invoice_delivery_log", op: "select", message: "boom" });
    const out = await overdue();
    expect(out.results[0]).toMatchObject({ status: "refused", code: "log_unreadable" });
    expect(h.resendCalls).toHaveLength(0);
    expect(delivery(inv1())).toEqual(before);
  });

  it("the Resend idempotency key does not vary with the caller's days_until_due (backstop only; the guard above does not depend on it)", async () => {
    await overdue({ days_until_due: 3 });
    h.db.tables.invoice_delivery_log = []; // simulate the log row being lost, so only the key stands in the way
    await overdue({ days_until_due: 9 });
    expect(h.resendKeys).toHaveLength(2);
    expect(h.resendKeys[0]).toBe(h.resendKeys[1]);
    expect(h.delivered).toHaveLength(1); // replayed by the harness's ASSUMED Resend behaviour; real retention is not verified
  });

  it("two requests interleaved in one JS thread send exactly one email, with Resend's replay switched OFF so only our guard is tested (NOT real concurrency)", async () => {
    h.resendIdempotency = false;
    const [a, b] = await Promise.all([overdue(), overdue()]);
    const statuses = [a.results[0].status, b.results[0].status].sort();
    expect(h.delivered).toHaveLength(1);
    expect(h.resendCalls).toHaveLength(1);
    expect(statuses.filter((s) => s === "sent")).toHaveLength(1);
    expect(statuses.filter((s) => s !== "sent")).toHaveLength(1);
    expect(inv1().delivery_status).toBe("sent");
  });
});

// ── 6. Bad requests ──────────────────────────────────────────────────────────
describe("overdue reminder: bad requests send nothing", () => {
  it("overdue_reminder without reminder:true is a 400", async () => {
    const { status, body } = await rawSend({ invoice_id: "inv-1", overdue_reminder: true });
    expect(status).toBe(400);
    expect(body.error).toMatch(/requires reminder:true/);
    expect(h.resendCalls).toHaveLength(0);
  });

  it("overdue_reminder with no invoice id is a 400 and never a sweep (even with the sweep token)", async () => {
    const before = structuredClone(h.db.tables.accounting_invoice);
    const { status } = await rawSend({ reminder: true, overdue_reminder: true, cron_token: "cron-token" });
    expect(status).toBe(400);
    expect(h.resendCalls).toHaveLength(0);
    expect(h.db.tables.accounting_invoice).toEqual(before);
  });

  it("a normal (non-overdue) reminder is unchanged: pre-due wording, days_until_due honoured", async () => {
    await h.callSendInvoices({ invoice_ids: ["inv-1"], reminder: true, days_until_due: 7 });
    expect(h.resendCalls[0].subject).toBe("Reminder: invoice LLC0005-INV-2026-0099 for Pat Doe — due in 7 days");
    expect(h.resendCalls[0].html).toMatch(/friendly reminder/);
  });
});

// ── Pure rules ───────────────────────────────────────────────────────────────
describe("overdueReminder.ts pure rules", () => {
  it("daysPastDue counts calendar days", () => {
    expect(daysPastDue("2026-11-04", "2026-12-09")).toBe(35);
    expect(daysPastDue("2026-12-09", "2026-12-09")).toBe(0);
    expect(daysPastDue("2026-12-20", "2026-12-09")).toBe(-11);
    expect(daysPastDue("2026-12-31", "2027-01-01")).toBe(1);
    expect(daysPastDue("2026-11-04T00:00:00+00:00", "2026-12-09")).toBe(35);
    expect(daysPastDue(null, "2026-12-09")).toBeNull();
    expect(daysPastDue("garbage", "2026-12-09")).toBeNull();
  });

  it("eligible invoice: ok with the server's day count", () => {
    expect(overdueReminderEligibility(invoice(), "2026-12-09")).toEqual({ ok: true, daysPastDue: 35 });
  });

  it("every refusal code the server can return has a message and is listed", () => {
    const seen = new Set<string>();
    const tryRow = (patch: Record<string, any>, today = "2026-12-09") => {
      const r = overdueReminderEligibility(invoice(patch), today);
      if (!r.ok) { seen.add(r.code); expect(r.reason.length).toBeGreaterThan(10); expect(r.reason).not.toMatch(/undefined|NaN|null/); }
    };
    tryRow({ is_soft_deleted: true }); tryRow({ status: "void" }); tryRow({ status: "paid" }); tryRow({ balance: 0 });
    tryRow({ due_date: null }); tryRow({ due_date: "2026-12-09" }); tryRow({ resend_id: null, delivered_at: null });
    tryRow({ resend_id: null, delivered_at: "2026-09-30T19:12:07.277Z", delivery_status: "portal_uploaded" });
    tryRow({ pending_past_due_notice: true });
    expect([...seen].sort()).toEqual(["deleted", "never_sent", "no_balance", "no_due_date", "not_emailed", "not_open", "not_past_due", "past_due_notice_pending", "voided"].sort());
    for (const c of seen) expect(OVERDUE_REFUSAL_CODES).toContain(c);
    for (const c of ["already_sent_today", "possibly_sent_today", "sent_today_not_recorded", "log_unreadable"]) expect(OVERDUE_REFUSAL_CODES).toContain(c);
  });

  it("sameDayBlocker: Pacific day, sandbox kept apart, unknown outcome blocks, definite failure does not", () => {
    const today = "2026-12-09";
    const row = (over: Record<string, any>) => ({ sent_at: "2026-12-09T20:00:00.000Z", resend_id: "re_1", error: null, sandbox: false, ...over });
    expect(sameDayBlocker([], today, false)).toBeNull();
    expect(sameDayBlocker(null, today, false)).toBeNull();
    expect(sameDayBlocker([row({})], today, false)?.code).toBe("already_sent_today");
    expect(sameDayBlocker([row({ sandbox: true })], today, false)).toBeNull();
    expect(sameDayBlocker([row({ sandbox: null })], today, false)?.code).toBe("already_sent_today");
    expect(sameDayBlocker([row({ sent_at: "2026-12-09T07:59:00.000Z" })], today, false)).toBeNull(); // Dec 8, 23:59 PST
    expect(sameDayBlocker([row({ sent_at: "2026-12-09T08:00:00.000Z" })], today, false)?.code).toBe("already_sent_today"); // Dec 9, 00:00 PST
    expect(sameDayBlocker([row({ sent_at: "2026-12-10T07:59:00.000Z" })], today, false)?.code).toBe("already_sent_today"); // Dec 9, 23:59 PST
    expect(sameDayBlocker([row({ sent_at: "2026-12-10T08:00:00.000Z" })], today, false)).toBeNull(); // Dec 10, 00:00 PST
    expect(sameDayBlocker([row({ resend_id: null, error: "outcome unknown: HTTP 502" })], today, false)?.code).toBe("possibly_sent_today");
    expect(sameDayBlocker([row({ resend_id: null, error: "resend error: {...}" })], today, false)).toBeNull();
  });

  it("wording lives in one place and is the text Troy approved on 2026-12-10", () => {
    const c = overdueReminderCopy({ number: "INV-1", residentName: "Pat Doe", dueDate: "2026-11-04", daysPastDue: 35 });
    expect(c.subject).toBe("Overdue reminder: invoice INV-1 for Pat Doe");
    expect(c.openingHtml).toBe(
      "<p>This is a reminder that invoice <b>INV-1</b> for Pat Doe was due on 11/04/2026 and is now <b>35 days past due</b>. A copy is attached.</p>"
      + "<p style=\"color:#666\">If you have already sent payment, thank you. Please contact us at 916-538-6066 so we can apply it.</p>");
    // The readable text, with the markup taken out, is exactly the approved sentence.
    const text = c.openingHtml.replace(/<\/p>/g, " ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    expect(text).toBe("This is a reminder that invoice INV-1 for Pat Doe was due on 11/04/2026 and is now 35 days past due. A copy is attached. If you have already sent payment, thank you. Please contact us at 916-538-6066 so we can apply it.");
  });
});
