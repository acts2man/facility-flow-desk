// Round 5 for send-collections-reminders:
//   ITEM 2 — the stuck-claim alert must not re-raise after a person resolves
//            it, and the scan is bounded to the last 2 days. It also skips a
//            claim already covered by a reminder_outcome_unknown alert.
//   ITEM 4 — max_per_run is capped at 10, and a timeout on the send-invoices
//            call is outcome UNKNOWN (claims stay 'claimed', nothing re-sends).
//
// Real handlers on FakeDb. FakeDb does NOT model concurrency or real timeouts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeHarness, invoice, Harness } from "../../_shared/__tests__/helpers/edgeHarness.ts";
import { reminderUnknownContextKey } from "../../_shared/billingAlerts.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

const T0 = new Date("2026-11-11T16:20:00.000Z");
const WORK_DATE = "2026-11-11"; // offset 7 => due 2026-11-18
const later = (min: number) => vi.setSystemTime(new Date(T0.getTime() + min * 60 * 1000));

let h: Harness;
const run = () => h.callCollections({ dry_run: false, trigger: "auto", work_date: WORK_DATE });
const stuckAlerts = () => h.db.tables.system_alert.filter((a) => a.alert_type === "collections_reminder_stuck_claimed");

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h = await makeHarness(() => import("../../send-invoices/index.ts"), () => import("../index.ts"));
  h.db.tables.accounting_invoice = []; // nothing eligible unless a test adds some
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const seedStuck = (over: Record<string, unknown> = {}) => {
  h.db.tables.collections_reminder_log.push({
    id: "stuck-1", work_date: "2026-11-10", days_offset: 7,
    invoice_id: "inv-stuck", invoice_number: "LLC0005-INV-2026-0042",
    dry_run: false, status: "claimed", resend_id: null,
    created_at: new Date(T0.getTime() - 40 * 60 * 1000).toISOString(), // 40 min ago
    track: "private_pay", trigger: "auto", ...over,
  });
};

describe("ITEM 2: stuck-claim alert does not re-raise", () => {
  it("raises one alert for a stuck claim", async () => {
    seedStuck();
    await run();
    expect(stuckAlerts()).toHaveLength(1);
  });

  it("repeat run while the alert is OPEN raises no second alert", async () => {
    seedStuck();
    await run();
    later(10);
    await run();
    expect(stuckAlerts()).toHaveLength(1);
  });

  it("after a person RESOLVES the alert, a later run does not raise it again", async () => {
    seedStuck();
    await run();
    expect(stuckAlerts()).toHaveLength(1);
    // A person resolves it.
    stuckAlerts()[0].resolved_at = new Date(T0.getTime() + 5 * 60 * 1000).toISOString();
    later(20);
    await run();
    // Still just the one (now-resolved) alert; no fresh open copy.
    expect(stuckAlerts()).toHaveLength(1);
    expect(stuckAlerts()[0].resolved_at).toBeTruthy();
  });

  it("a claim older than 2 days is ignored (no alert)", async () => {
    seedStuck({ created_at: new Date(T0.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString() });
    await run();
    expect(stuckAlerts()).toHaveLength(0);
  });

  it("skips a claim already covered by a reminder_outcome_unknown alert for the same invoice + day", async () => {
    seedStuck({ work_date: WORK_DATE });
    // An unknown-outcome alert already exists for this invoice + work date.
    h.db.tables.system_alert.push({
      id: "ru-1", context_key: reminderUnknownContextKey("inv-stuck", WORK_DATE),
      alert_domain: "billing", resolved_at: null,
    });
    await run();
    expect(stuckAlerts()).toHaveLength(0);
  });

  it("if today's collections_reminder_log read fails, nothing is sent (fail closed)", async () => {
    // The stuck scan is the 1st select (empty here); fail from the 2nd select on.
    let n = 0;
    h.db.fail({ table: "collections_reminder_log", op: "select", message: "today read boom", times: 99, match: () => { n++; return n >= 2; } });
    const out = await run();
    expect(out.ok).toBe(false);
    expect(String(out.error)).toMatch(/collections_reminder_log/);
    expect(h.resendCalls.length).toBe(0);
  });
});

describe("ITEM 4: collections run is bounded", () => {
  const manyEligible = (count: number) => {
    h.db.tables.accounting_invoice = Array.from({ length: count }, (_, i) =>
      invoice({ id: `inv-${i + 1}`, number: `LLC0005-INV-2026-${String(200 + i).padStart(4, "0")}`,
        due_date: "2026-11-18", delivery_status: "sent" }));
  };

  it("max_per_run is capped at 10 even when 50 is requested", async () => {
    manyEligible(12);
    const out = await h.callCollections({ dry_run: false, trigger: "auto", work_date: WORK_DATE, max_per_run: 50 });
    expect(out.sent).toBe(10);
    expect(out.remaining).toBe(2);
    expect(h.resendCalls.length).toBe(10);
  });

  it("a timeout on the send-invoices call is outcome UNKNOWN: claims stay 'claimed', nothing re-sends", async () => {
    manyEligible(1);
    h.sendInvoicesOverride = async () => { throw new DOMException("The signal has been aborted", "TimeoutError"); };
    const out = await run();
    expect(out.ok).toBe(false);
    const claim = h.db.tables.collections_reminder_log.find((r) => r.invoice_id === "inv-1");
    expect(claim?.status).toBe("claimed");
    // A later run the same day does not re-send it (claim is final for the day).
    h.sendInvoicesOverride = null;
    later(10);
    await run();
    expect(h.resendCalls.length).toBe(0);
  });
});
