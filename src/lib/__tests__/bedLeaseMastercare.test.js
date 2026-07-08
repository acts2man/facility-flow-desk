import { describe, it, expect } from "vitest";
import {
  BED_LEASE_LLC_ID,
  MC_PAYER_ALIAS_IDS,
  mcInvoiceFilter,
  liveMcInvoices,
  sumMc,
  mcByMonth,
  matchedMargin,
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
    // r1 = MasterCare (matches), r2 = Edward Harrison-style R&B/PP (payout, no MC).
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
