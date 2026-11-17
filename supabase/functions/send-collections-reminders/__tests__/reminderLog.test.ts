// send-collections-reminders end to end: the real collections handler calls
// the real send-invoices handler through the stubbed fetch, on one FakeDb.
// FakeDb does NOT model concurrency (two cron runs overlapping is not shown).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeHarness, invoice, Harness } from "../../_shared/__tests__/helpers/edgeHarness.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

const T0 = new Date("2026-10-28T16:20:00.000Z");
const WORK_DATE = "2026-10-28"; // invoices due 2026-11-04 = 7 days out
const later = (min: number) => vi.setSystemTime(new Date(T0.getTime() + min * 60 * 1000));

let h: Harness;
const run = () => h.callCollections({ dry_run: false, trigger: "auto", work_date: WORK_DATE });
const realSendsTo = (number: string) =>
  h.resendCalls.filter((c) => String(c.subject).includes(number)).length;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h = await makeHarness(() => import("../../send-invoices/index.ts"), () => import("../index.ts"));
  h.db.tables.accounting_invoice = [invoice()];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("FIX 2: the reminder log decides what is never re-sent", () => {
  it("baseline: one run sends once; the next run sends nothing", async () => {
    await run();
    later(10);
    await run();
    expect(h.resendCalls).toHaveLength(1);
  });

  it("log insert fails -> no repeat send on the next run", async () => {
    h.db.fail({ table: "collections_reminder_log", op: "insert", message: "boom log insert" });
    const first = await run();
    expect(first.ok).toBe(false);
    expect(String(first.error)).toMatch(/boom log insert/);
    later(10);
    await run();
    later(10);
    await run();
    expect(realSendsTo("LLC0005-INV-2026-0099")).toBe(1);
  });

  it("result write after the send fails -> no repeat send on the next run", async () => {
    // The first insert (claim) works; the write that records the outcome fails.
    h.db.fail({ table: "collections_reminder_log", op: "update", message: "boom log update" });
    await run();
    later(10);
    await run();
    expect(realSendsTo("LLC0005-INV-2026-0099")).toBe(1);
  });

  it("Resend fails on the 2nd invoice of a 3-invoice batch -> 1 and 3 never re-sent, 2 retried once", async () => {
    h.db.tables.accounting_invoice = [
      invoice({ id: "inv-1", number: "N-0001" }),
      invoice({ id: "inv-2", number: "N-0002" }),
      invoice({ id: "inv-3", number: "N-0003" }),
    ];
    h.resendRejects = (_p, n) => n === 2;
    const first = await run();
    expect(first.sent).toBe(2);
    expect(first.failed).toBe(1);
    later(10);
    await run();
    later(10);
    await run();
    expect(realSendsTo("N-0001")).toBe(1);
    expect(realSendsTo("N-0003")).toBe(1);
    expect(realSendsTo("N-0002")).toBe(2); // one rejected attempt + one delivered
    for (const id of ["inv-1", "inv-2", "inv-3"]) {
      expect(h.db.tables.accounting_invoice.find((r) => r.id === id)!.delivery_status).toBe("sent");
    }
  });

  it("send-invoices times out mid-batch (after emailing) -> nothing is re-sent on later runs", async () => {
    h.db.tables.accounting_invoice = [
      invoice({ id: "inv-1", number: "N-0001" }),
      invoice({ id: "inv-2", number: "N-0002" }),
      invoice({ id: "inv-3", number: "N-0003" }),
    ];
    h.sendInvoicesOverride = async (body) => {
      // The emails go out, then the connection dies before a response.
      await h.sendInvoices(new Request("http://edge/send-invoices", {
        method: "POST", headers: { Authorization: "Bearer service-key" }, body: JSON.stringify(body),
      }));
      throw new Error("timeout");
    };
    const first = await run();
    expect(first.ok).toBe(false);
    expect(h.resendCalls).toHaveLength(3);
    h.sendInvoicesOverride = null;
    later(10);
    await run();
    later(10);
    await run();
    expect(h.resendCalls).toHaveLength(3);
  });

  it("send-invoices returns a 500 / non-JSON body -> not retried automatically", async () => {
    h.sendInvoicesOverride = async () => new Response("<html>502</html>", { status: 502 });
    const first = await run();
    expect(first.ok).toBe(false);
    h.sendInvoicesOverride = null;
    later(10);
    await run();
    expect(h.resendCalls).toHaveLength(0);
  });
});

describe("terminal results for the day", () => {
  it("sandbox no_recipient reminder is not retried every 10 minutes", async () => {
    h.db.tables.app_config[0].value = "on";
    // The RPC skips "" and finds payer_email; send-invoices' ?? chain stops at ""
    // and resolves no recipient.
    h.db.tables.billing_profile[0].billing_contact_email = "";
    await run();
    later(10);
    await run();
    later(10);
    await run();
    expect(h.resendCalls.length).toBeLessThanOrEqual(1);
    const statuses = h.db.tables.collections_reminder_log.map((r) => r.status);
    expect(statuses).not.toContain("failed");
  });

  it("an address the RPC accepts but send-invoices would really send badly is not attempted, and not retried", async () => {
    h.db.tables.billing_profile[0].billing_contact_email = "   ";
    await run();
    later(10);
    await run();
    expect(h.resendCalls).toHaveLength(0);
    const statuses = h.db.tables.collections_reminder_log.map((r) => r.status);
    expect(statuses).toContain("bad_address");
  });
});

describe("FIX C: two overlapping runs claiming the same invoice", () => {
  // Another run's claim lands between this run's read of today's log and its
  // own claim insert. FakeDb runs this in a fixed order; it is NOT a test of
  // real concurrent requests.
  const otherRunClaims = (invoiceId: string) => {
    let fired = false;
    h.db.hooks.beforeInsert = (table, rows) => {
      if (fired || table !== "collections_reminder_log") return;
      if (!rows.some((r) => r.invoice_id === invoiceId && r.status === "claimed")) return;
      fired = true;
      h.db.tables.collections_reminder_log.push({
        id: "other-run-claim", work_date: WORK_DATE, days_offset: 7, invoice_id: invoiceId,
        // The other run inserted first, so its created_at is earlier.
        dry_run: false, status: "claimed", created_at: new Date(Date.now() - 1000).toISOString(), track: "private_pay", trigger: "auto",
      });
    };
  };
  const twoInvoices = () => {
    h.db.tables.accounting_invoice = [
      invoice({ id: "inv-1", number: "N-0001" }),
      invoice({ id: "inv-2", number: "N-0002" }),
    ];
  };

  it("with the unique index: the clashing invoice is not sent, the other one is", async () => {
    h.db.uniques.push({
      table: "collections_reminder_log", cols: ["work_date", "invoice_id"], name: "crl_one_claim_per_day",
      where: (r) => r.dry_run === false && (r.status === "claimed" || r.status === "sent"),
    });
    twoInvoices();
    otherRunClaims("inv-1");
    await run();
    expect(realSendsTo("N-0001")).toBe(0);
    expect(realSendsTo("N-0002")).toBe(1);
  });

  it("without the index (migration not applied yet): the clashing invoice is still not sent", async () => {
    twoInvoices();
    otherRunClaims("inv-1");
    await run();
    expect(realSendsTo("N-0001")).toBe(0);
    expect(realSendsTo("N-0002")).toBe(1);
    const mine = h.db.tables.collections_reminder_log.find((r) => r.invoice_id === "inv-1" && r.id !== "other-run-claim");
    expect(mine?.status).toBe("skipped_already_claimed");
  });

  it("a non-unique claim error on the 2nd of 3 invoices -> nothing sent; the next run sends each once", async () => {
    h.db.tables.accounting_invoice = [
      invoice({ id: "inv-1", number: "N-0001" }),
      invoice({ id: "inv-2", number: "N-0002" }),
      invoice({ id: "inv-3", number: "N-0003" }),
    ];
    h.db.fail({ table: "collections_reminder_log", op: "insert", match: (rows) => rows.some((r: any) => r.invoice_id === "inv-2"), message: "boom claim" });
    const first = await run();
    expect(first.ok).toBe(false);
    expect(h.resendCalls).toHaveLength(0);
    later(10);
    await run();
    later(10);
    await run();
    expect(realSendsTo("N-0001")).toBe(1);
    expect(realSendsTo("N-0002")).toBe(1);
    expect(realSendsTo("N-0003")).toBe(1);
  });
});

describe("ITEM 3: no-index fallback, symmetric overlap (FakeDb, fixed order; not real concurrency)", () => {
  const otherRunClaimAt = (invoiceId: string, createdAt: string, id: string) => {
    let fired = false;
    h.db.hooks.beforeInsert = (table, rows) => {
      if (fired || table !== "collections_reminder_log") return;
      if (!rows.some((r) => r.invoice_id === invoiceId && r.status === "claimed")) return;
      fired = true;
      h.db.tables.collections_reminder_log.push({
        id, work_date: WORK_DATE, days_offset: 7, invoice_id: invoiceId,
        dry_run: false, status: "claimed", created_at: createdAt, track: "private_pay", trigger: "auto",
      });
    };
  };

  it("the other run's claim is NEWER -> this run keeps going and sends (the other run is the one that backs off)", async () => {
    otherRunClaimAt("inv-1", new Date(T0.getTime() + 1000).toISOString(), "zzzz-later");
    await run();
    expect(realSendsTo("LLC0005-INV-2026-0099")).toBe(1);
  });

  it("the other run's claim is OLDER -> this run backs off and sends nothing", async () => {
    otherRunClaimAt("inv-1", new Date(T0.getTime() - 1000).toISOString(), "aaaa-earlier");
    await run();
    expect(realSendsTo("LLC0005-INV-2026-0099")).toBe(0);
    const mine = h.db.tables.collections_reminder_log.find((r) => r.invoice_id === "inv-1" && r.id !== "aaaa-earlier");
    expect(mine?.status).toBe("skipped_already_claimed");
  });
});
