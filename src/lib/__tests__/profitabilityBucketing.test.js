import { describe, it, expect } from "vitest";
import { invoiceServiceMonth, invoiceServicePeriod, marginPct } from "@/lib/financeUtils";

describe("invoiceServicePeriod / invoiceServiceMonth (BUG 1 — revenue bucketed by service period)", () => {
  it("buckets by period_start, not the issue date", () => {
    // Invoice issued in June but covering March service → belongs to March.
    const inv = { date: "2026-06-02", period_start: "2026-03-01", total: 5935.35 };
    expect(invoiceServicePeriod(inv)).toBe("2026-03-01");
    expect(invoiceServiceMonth(inv)).toBe("2026-03");
  });

  it("falls back to the issue date only when period_start is missing (legacy rows)", () => {
    const inv = { date: "2026-02-15", period_start: null, total: 100 };
    expect(invoiceServiceMonth(inv)).toBe("2026-02");
  });

  it("returns null when there is no usable date", () => {
    expect(invoiceServiceMonth({})).toBeNull();
    expect(invoiceServicePeriod({})).toBeNull();
  });

  it("keeps March's own revenue in March (the LLC-0002 case)", () => {
    // 11 invoices covering March, issued across Feb / Mar / Jun. Bucketed by
    // service period they all land in March and sum to the real figure.
    const marchInvoices = [
      { date: "2026-02-01", period_start: "2026-03-01", total: 5920.51 },
      { date: "2026-03-01", period_start: "2026-03-01", total: 25237.12 },
      { date: "2026-06-02", period_start: "2026-03-01", total: 5935.35 },
    ];
    const marchTotal = marchInvoices
      .filter(i => invoiceServiceMonth(i) === "2026-03")
      .reduce((s, i) => s + i.total, 0);
    expect(marchTotal).toBeCloseTo(37092.98, 2);
  });
});

describe("marginPct (BUG 2 — margin divide-by-zero / near-zero)", () => {
  it("returns '—' when income is exactly zero", () => {
    expect(marginPct(-57294, 0)).toBe("—");
  });

  it("returns '—' when income is a stray sub-dollar amount (the -572,941,700% case)", () => {
    // $0.01 of coded income against a full month of expenses used to yield an
    // absurd percentage; it must now read as "—".
    expect(marginPct(-57294.17, 0.01)).toBe("—");
  });

  it("computes a real margin when income is material", () => {
    expect(marginPct(-20201, 37093)).toBe("-54.5");
    expect(marginPct(9000, 36000)).toBe("25.0");
  });
});
