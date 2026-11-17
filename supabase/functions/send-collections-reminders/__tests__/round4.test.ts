// Round 4 for send-collections-reminders:
//   ITEM 2a — when the send-invoices CALL itself gives an unknown outcome (the
//             whole call failed, not one invoice), the run raises one open
//             billing alert per claimed invoice, deduped by invoice + Pacific
//             date, so these reminders no longer fail silently.
//   ITEM 2b — a collections_reminder_log row stuck in 'claimed' for >30 min
//             with no resend_id is surfaced as one deduped alert at the START
//             of each run (no cron added); a repeat run raises no second alert.
//
// Real handlers on FakeDb. FakeDb does NOT model concurrency.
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
const alerts = () => h.db.tables.system_alert;
const billingAlerts = () => alerts().filter((a) => a.alert_domain === "billing");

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

describe("ITEM 2a: the collections run's own unknown-outcome path alerts someone", () => {
  it("send-invoices answers 502 (whole call unknown) -> one open billing alert for the claimed invoice", async () => {
    h.sendInvoicesOverride = async () => new Response("<html>502</html>", { status: 502 });
    const out = await run();
    expect(out.ok).toBe(false);
    expect(billingAlerts()).toHaveLength(1);
    const a = billingAlerts()[0];
    expect(a.severity).toBe("warning");
    expect(a.notify_roles).toEqual(["accounting_manager"]);
    expect(a.context_key).toContain("inv-1");
    expect(a.context_key).toContain("2026-10-28");
    expect(a.title + a.description).toContain("LLC0005-INV-2026-0099");
  });

  it("a later run the same day does not raise a second alert (claim is final; invoice not re-attempted)", async () => {
    h.sendInvoicesOverride = async () => new Response("<html>502</html>", { status: 502 });
    await run();
    h.sendInvoicesOverride = null;
    later(10);
    await run();
    expect(billingAlerts()).toHaveLength(1);
  });
});

describe("ITEM 2b: a stuck 'claimed' reminder row surfaces as an alert at the start of the run", () => {
  const seedStuckClaim = () => {
    h.db.tables.collections_reminder_log.push({
      id: "stuck-1", work_date: "2026-10-27", days_offset: 7,
      invoice_id: "inv-stuck", invoice_number: "LLC0005-INV-2026-0042", amount: 500,
      dry_run: false, status: "claimed", resend_id: null,
      created_at: new Date(T0.getTime() - 40 * 60 * 1000).toISOString(), // 40 min ago
      track: "private_pay", trigger: "auto",
    });
  };

  it("one stuck claim (>30 min, no resend_id) -> one deduped billing alert naming the invoice", async () => {
    seedStuckClaim();
    await run();
    const stuckAlerts = billingAlerts().filter((a) => String(a.context_key).includes("stuck"));
    expect(stuckAlerts).toHaveLength(1);
    const a = stuckAlerts[0];
    expect(a.severity).toBe("warning");
    expect(a.notify_roles).toEqual(["accounting_manager"]);
    expect(a.context_key).toContain("stuck-1");
    expect(a.title + a.description).toContain("LLC0005-INV-2026-0042");
  });

  it("a repeat run does not raise a second alert for the same stuck row", async () => {
    seedStuckClaim();
    await run();
    later(10);
    await run();
    const stuckAlerts = billingAlerts().filter((a) => String(a.context_key).includes("stuck"));
    expect(stuckAlerts).toHaveLength(1);
  });

  it("a 'claimed' row younger than 30 minutes is NOT alerted", async () => {
    h.db.tables.collections_reminder_log.push({
      id: "fresh-1", work_date: WORK_DATE, days_offset: 7,
      invoice_id: "inv-fresh", invoice_number: "LLC0005-INV-2026-0043",
      dry_run: false, status: "claimed", resend_id: null,
      created_at: new Date(T0.getTime() - 5 * 60 * 1000).toISOString(), // 5 min ago
      track: "private_pay", trigger: "auto",
    });
    await run();
    const stuckAlerts = billingAlerts().filter((a) => String(a.context_key).includes("stuck"));
    expect(stuckAlerts).toHaveLength(0);
  });

  it("if the stuck-claim scan query fails, the run still proceeds and sends", async () => {
    // One fault on the first collections_reminder_log SELECT (the stuck scan).
    h.db.fail({ table: "collections_reminder_log", op: "select", message: "stuck scan boom" });
    const out = await run();
    expect(out.ok).toBe(true);
    expect(h.resendCalls.length).toBe(1);
  });
});

describe("ITEM 2 regression: today's log unreadable stays fail-closed with no send", () => {
  it("when today's collections_reminder_log read fails, nothing is sent", async () => {
    // The stuck-claim scan is the 1st SELECT on this table (empty table, so it
    // passes). The read that must fail is the 2nd — today's rows. Fail from the
    // 2nd SELECT onward with a counter in the fault's match.
    let selects = 0;
    h.db.fail({ table: "collections_reminder_log", op: "select", message: "today read boom", times: 99, match: () => { selects++; return selects >= 2; } });
    const out = await run();
    expect(out.ok).toBe(false);
    expect(String(out.error)).toMatch(/collections_reminder_log/);
    expect(h.resendCalls.length).toBe(0);
  });
});
