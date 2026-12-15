import { describe, it, expect } from "vitest";
import {
  BED_LEASE_LLC_ID,
  MC_PAYER_ALIAS_IDS,
  mcInvoiceFilter,
  liveMcInvoices,
  sumMc,
  mcByMonth,
  matchedMargin,
  mcClearedKeys,
  buildPayoutQueue,
} from "@/lib/bedLeaseMastercare";

// Mirror of the pages' monthIndex: collapse a date to year*12+month from the
// YYYY-MM prefix (timezone-safe), null on unparseable input.
function monthIndex(val) {
  const s = String(val ?? "");
  const m = /^(\d{4})-(\d{2})/.exec(s);
  if (m) return Number(m[1]) * 12 + (Number(m[2]) - 1);
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.getFullYear() * 12 + d.getMonth();
}

describe("mcInvoiceFilter", () => {
  it("pins llc_id and the two MC payer aliases", () => {
    expect(mcInvoiceFilter()).toEqual({
      llc_id: BED_LEASE_LLC_ID,
      payer_alias_id: { $in: MC_PAYER_ALIAS_IDS },
    });
    expect(BED_LEASE_LLC_ID).toBe("LLC-0013");
    expect(MC_PAYER_ALIAS_IDS).toHaveLength(2);
  });

  it("merges extra scope keys (e.g. facility_id) without dropping the base filter", () => {
    expect(mcInvoiceFilter({ facility_id: "fac-1" })).toEqual({
      llc_id: "LLC-0013",
      payer_alias_id: { $in: MC_PAYER_ALIAS_IDS },
      facility_id: "fac-1",
    });
  });
});

describe("liveMcInvoices — COALESCE(is_soft_deleted, false) = false", () => {
  it("keeps NULL/false/undefined and drops only true", () => {
    const rows = [
      { id: 1, is_soft_deleted: null },
      { id: 2, is_soft_deleted: false },
      { id: 3 }, // undefined
      { id: 4, is_soft_deleted: true },
    ];
    expect(liveMcInvoices(rows).map(r => r.id)).toEqual([1, 2, 3]);
  });

  it("tolerates a nullish input", () => {
    expect(liveMcInvoices(undefined)).toEqual([]);
  });
});

describe("sumMc — sacred trio", () => {
  it("sums total / amount_paid / balance and coerces bad numbers to 0", () => {
    const invoices = [
      { total: 1000, amount_paid: 400, balance: 600 },
      { total: "250.50", amount_paid: 0, balance: "250.50" },
      { total: null, amount_paid: undefined, balance: "oops" },
    ];
    expect(sumMc(invoices)).toEqual({ billed: 1250.5, paid: 400, owes: 850.5 });
  });

  it("empty input sums to zero", () => {
    expect(sumMc([])).toEqual({ billed: 0, paid: 0, owes: 0 });
  });
});

describe("mcByMonth — bucket by period_start month", () => {
  it("attributes a period-spanning invoice to the month of period_start", () => {
    const invoices = [
      { period_start: "2026-01-28", period_end: "2026-02-27", total: 100, amount_paid: 100, balance: 0 },
      { period_start: "2026-01-01", period_end: "2026-01-31", total: 50, amount_paid: 20, balance: 30 },
      { period_start: "2026-02-10", period_end: "2026-03-09", total: 200, amount_paid: 0, balance: 200 },
    ];
    const buckets = mcByMonth(invoices, monthIndex);
    const jan = 2026 * 12 + 0;
    const feb = 2026 * 12 + 1;
    expect(buckets.get(jan)).toEqual({ billed: 150, paid: 120, owes: 30 });
    expect(buckets.get(feb)).toEqual({ billed: 200, paid: 0, owes: 200 });
  });

  it("skips invoices whose period_start does not resolve to a month", () => {
    const buckets = mcByMonth([{ period_start: "not-a-date", total: 100 }], monthIndex);
    expect(buckets.size).toBe(0);
  });
});

describe("matchedMargin — INNER join MC invoices × payout obligations on (resident, month)", () => {
  it("(a) counts a resident with MC billing AND a payout in the same month", () => {
    const invoices = [{ resident_id: "r1", period_start: "2026-03-01", total: 5000 }];
    const obligations = [{ resident_id: "r1", service_month: "2026-03-01", amount_owed: 3000 }];
    const r = matchedMargin(invoices, obligations);
    expect(r.mcBilled).toBe(5000);
    expect(r.payoutOwed).toBe(3000);
    expect(r.margin).toBe(2000);
    expect(r.matchedMonths).toBe(1);
  });

  it("(b) excludes an R&B/PP resident who has a payout but no MC invoice", () => {
    // r1 = MasterCare (matches), r2 = Gale Rookwood-style R&B/PP (payout, no MC).
    const invoices = [{ resident_id: "r1", period_start: "2026-03-01", total: 5000 }];
    const obligations = [
      { resident_id: "r1", service_month: "2026-03-01", amount_owed: 3000 },
      { resident_id: "r2", service_month: "2026-03-01", amount_owed: 4000 },
    ];
    const r = matchedMargin(invoices, obligations);
    // r2's payout never enters the total — only r1's matched month counts.
    expect(r.mcBilled).toBe(5000);
    expect(r.payoutOwed).toBe(3000);
    expect(r.margin).toBe(2000);
    expect(r.matchedMonths).toBe(1);
  });

  it("(c) excludes a month with an MC invoice but no matching payout", () => {
    const invoices = [
      { resident_id: "r1", period_start: "2026-03-01", total: 5000 }, // matched
      { resident_id: "r1", period_start: "2026-04-01", total: 6000 }, // no payout yet
    ];
    const obligations = [{ resident_id: "r1", service_month: "2026-03-01", amount_owed: 3000 }];
    const r = matchedMargin(invoices, obligations);
    expect(r.mcBilled).toBe(5000); // April's 6000 is excluded
    expect(r.payoutOwed).toBe(3000);
    expect(r.margin).toBe(2000);
    expect(r.matchedMonths).toBe(1);
  });

  it("(d) marginPct = margin / mcBilled * 100, and is 0 when nothing matches", () => {
    const invoices = [
      { resident_id: "r1", period_start: "2026-03-01", total: 8000 },
      { resident_id: "r2", period_start: "2026-03-01", total: 2000 },
    ];
    const obligations = [
      { resident_id: "r1", service_month: "2026-03-01", amount_owed: 3000 },
      { resident_id: "r2", service_month: "2026-03-01", amount_owed: 500 },
    ];
    const r = matchedMargin(invoices, obligations);
    expect(r.mcBilled).toBe(10000);
    expect(r.payoutOwed).toBe(3500);
    expect(r.margin).toBe(6500);
    expect(r.marginPct).toBeCloseTo(65, 10);
    expect(r.matchedMonths).toBe(2);

    // No overlap → mcBilled 0 → marginPct guarded to 0 (no divide-by-zero NaN).
    const none = matchedMargin(
      [{ resident_id: "r1", period_start: "2026-03-01", total: 5000 }],
      [{ resident_id: "r2", service_month: "2026-03-01", amount_owed: 3000 }],
    );
    expect(none.mcBilled).toBe(0);
    expect(none.margin).toBe(0);
    expect(none.marginPct).toBe(0);
    expect(none.matchedMonths).toBe(0);
  });

  it("sums multiple invoices/obligations within the same (resident, month) bucket", () => {
    const invoices = [
      { resident_id: "r1", period_start: "2026-03-01", total: 2000 },
      { resident_id: "r1", period_start: "2026-03-15", total: 1000 },
    ];
    const obligations = [
      { resident_id: "r1", service_month: "2026-03-01", amount_owed: 1200 },
      { resident_id: "r1", service_month: "2026-03-01", amount_owed: 800 },
    ];
    const r = matchedMargin(invoices, obligations);
    expect(r.mcBilled).toBe(3000);
    expect(r.payoutOwed).toBe(2000);
    expect(r.matchedMonths).toBe(1);
  });
});

describe("mcClearedKeys — MC has fully paid a resident-month", () => {
  it("clears only when SUM(balance)===0 AND SUM(amount_paid)>0", () => {
    const keys = mcClearedKeys([
      { resident_id: "r1", period_start: "2026-03-01", amount_paid: 6000, balance: 0 },   // cleared
      { resident_id: "r2", period_start: "2026-03-01", amount_paid: 0, balance: 6000 },   // unpaid
      { resident_id: "r3", period_start: "2026-03-01", amount_paid: 3000, balance: 3000 },// partial
      { resident_id: "r4", period_start: "2026-03-01", amount_paid: 0, balance: 0 },      // zero-dollar
    ]);
    expect(keys.has(`r1|${monthIndex("2026-03-01")}`)).toBe(true);
    expect(keys.has(`r2|${monthIndex("2026-03-01")}`)).toBe(false);
    expect(keys.has(`r3|${monthIndex("2026-03-01")}`)).toBe(false);
    expect(keys.has(`r4|${monthIndex("2026-03-01")}`)).toBe(false);
  });

  it("aggregates every invoice in the same resident-month before deciding", () => {
    const keys = mcClearedKeys([
      { resident_id: "r1", period_start: "2026-03-01", amount_paid: 3000, balance: 3000 },
      { resident_id: "r1", period_start: "2026-03-20", amount_paid: 3000, balance: -3000 },
    ]);
    expect(keys.has(`r1|${monthIndex("2026-03-01")}`)).toBe(true);
  });

  it("skips invoices with no resident or an unparseable period_start", () => {
    expect(mcClearedKeys([
      { resident_id: null, period_start: "2026-03-01", amount_paid: 100, balance: 0 },
      { resident_id: "r1", period_start: "not-a-date", amount_paid: 100, balance: 0 },
    ]).size).toBe(0);
  });
});

describe("buildPayoutQueue — unpaid obligations grouped home → resident → month", () => {
  const cleared = { resident_id: "r1", period_start: "2026-03-01", amount_paid: 6000, balance: 0 };
  const homeNameFor = (fid) => (fid === "f1" ? "Aspen House" : fid === "f2" ? "Birch Home" : "Unknown home");
  const residentNameFor = (rid) => ({ r1: "Ann Reyes", r2: "Bob Cole", r3: "Cara Diaz" }[rid] || rid);

  it("(a) tags a cleared unpaid month ready and totals it", () => {
    const q = buildPayoutQueue([cleared], [
      { id: "o1", facility_id: "f1", resident_id: "r1", service_month: "2026-03-01", amount_owed: 4200, status: "pending_mc" },
    ], { homeNameFor, residentNameFor });

    expect(q.readyTotal).toBe(4200);
    expect(q.unpaidTotal).toBe(4200);
    expect(q.homes).toHaveLength(1);
    expect(q.homes[0]).toMatchObject({ facility_id: "f1", home: "Aspen House", readyTotal: 4200, unpaidTotal: 4200 });
    const res = q.homes[0].residents[0];
    expect(res).toMatchObject({ resident_id: "r1", name: "Ann Reyes", discharged: false, readyTotal: 4200, readyCount: 1 });
    expect(res.months).toEqual([
      { obligation_id: "o1", service_month: "2026-03-01", monthIdx: monthIndex("2026-03-01"), amount: 4200, cleared: true, status: "pending_mc", notes: null },
    ]);
  });

  it("(b) KEEPS an awaiting-MasterCare month, marked cleared:false", () => {
    const q = buildPayoutQueue([
      { resident_id: "r1", period_start: "2026-03-01", amount_paid: 0, balance: 6000 },
    ], [
      { id: "o1", facility_id: "f1", resident_id: "r1", service_month: "2026-03-01", amount_owed: 4200, status: "pending_mc" },
    ], { homeNameFor, residentNameFor });

    expect(q.readyTotal).toBe(0);
    expect(q.unpaidTotal).toBe(4200);
    expect(q.homes[0].residents[0].months[0].cleared).toBe(false);
    expect(q.homes[0].residents[0].readyCount).toBe(0);
  });

  it("(c) excludes obligations already paid to the home", () => {
    const q = buildPayoutQueue([cleared], [
      { id: "o1", facility_id: "f1", resident_id: "r1", service_month: "2026-03-01", amount_owed: 4200, status: "paid" },
    ], { homeNameFor, residentNameFor });
    expect(q.homes).toHaveLength(0);
    expect(q.unpaidTotal).toBe(0);
  });

  it("(d) a partially-paid MC month is not ready", () => {
    const q = buildPayoutQueue([
      { resident_id: "r1", period_start: "2026-03-01", amount_paid: 3000, balance: 3000 },
    ], [
      { id: "o1", facility_id: "f1", resident_id: "r1", service_month: "2026-03-01", amount_owed: 4200, status: "pending_mc" },
    ], { homeNameFor, residentNameFor });
    expect(q.readyTotal).toBe(0);
    expect(q.homes[0].residents[0].months[0].cleared).toBe(false);
  });

  it("(e) keeps a DISCHARGED resident's unpaid month and tags it", () => {
    // Reese Thornbury's June: moved out, still owed. Must never be filtered away.
    const q = buildPayoutQueue([], [
      { id: "o1", facility_id: "f1", resident_id: "r3", service_month: "2026-06-01", amount_owed: 1800, status: "pending_mc" },
    ], { homeNameFor, residentNameFor, isDischarged: (rid) => rid === "r3" });

    expect(q.unpaidTotal).toBe(1800);
    expect(q.homes[0].residents[0]).toMatchObject({ resident_id: "r3", discharged: true });
  });

  it("(f) sorts homes and residents alphabetically, months chronologically", () => {
    const q = buildPayoutQueue([], [
      { id: "o1", facility_id: "f2", resident_id: "r2", service_month: "2026-05-01", amount_owed: 100, status: "pending_mc" },
      { id: "o2", facility_id: "f1", resident_id: "r2", service_month: "2026-04-01", amount_owed: 200, status: "pending_mc" },
      { id: "o3", facility_id: "f1", resident_id: "r1", service_month: "2026-06-01", amount_owed: 300, status: "pending_mc" },
      { id: "o4", facility_id: "f1", resident_id: "r1", service_month: "2026-02-01", amount_owed: 400, status: "pending_mc" },
    ], { homeNameFor, residentNameFor });

    expect(q.homes.map(h => h.home)).toEqual(["Aspen House", "Birch Home"]);
    expect(q.homes[0].residents.map(r => r.name)).toEqual(["Ann Reyes", "Bob Cole"]);
    expect(q.homes[0].residents[0].months.map(m => m.service_month)).toEqual(["2026-02-01", "2026-06-01"]);
    expect(q.homes[0].unpaidTotal).toBe(900);
    expect(q.unpaidTotal).toBe(1000);
  });

  it("(g) hides obligations dismissed after a payout, ahead of the refetch", () => {
    const obligations = [
      { id: "o1", facility_id: "f1", resident_id: "r1", service_month: "2026-03-01", amount_owed: 4200, status: "pending_mc" },
      { id: "o2", facility_id: "f1", resident_id: "r1", service_month: "2026-04-01", amount_owed: 4200, status: "pending_mc" },
    ];
    const q = buildPayoutQueue([cleared], obligations, {
      homeNameFor, residentNameFor, dismissedObligationIds: ["o1"],
    });
    expect(q.unpaidTotal).toBe(4200);
    expect(q.homes[0].residents[0].months.map(m => m.obligation_id)).toEqual(["o2"]);
  });

  it("(h) skips obligations with no resident_id (cannot be paid via the RPC)", () => {
    const q = buildPayoutQueue([], [
      { id: "o1", facility_id: "f1", resident_id: null, service_month: "2026-03-01", amount_owed: 999, status: "pending_mc" },
    ], { homeNameFor, residentNameFor });
    expect(q.homes).toHaveLength(0);
    expect(q.unpaidTotal).toBe(0);
  });

  it("(i) tolerates nullish inputs", () => {
    const q = buildPayoutQueue(null, null);
    expect(q).toMatchObject({ homes: [], readyTotal: 0, unpaidTotal: 0 });
  });
});
