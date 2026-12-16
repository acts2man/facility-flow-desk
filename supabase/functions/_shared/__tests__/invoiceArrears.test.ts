import { describe, it, expect } from "vitest";
import {
  buildArrearsBlock,
  compareCascadeOrder,
  isCollectible,
  ordinalDay,
  selectArrearsInvoices,
  sameCompany,
  arrearsBlockHtml,
} from "../invoiceArrears.ts";

const inv = (over = {}) => ({
  id: "cur",
  number: "LLC01-INV-2026-0100",
  period_start: "2026-09-01",
  period_end: "2026-09-30",
  due_date: "2026-09-04",
  created_at: "2026-09-01T00:00:00Z",
  balance: 600,
  status: "open",
  is_soft_deleted: false,
  voided_at: null,
  ...over,
});

describe("isCollectible", () => {
  it("keeps an open invoice carrying a balance", () => {
    expect(isCollectible(inv())).toBe(true);
  });

  it("drops paid, void, soft-deleted, voided and zero-balance rows", () => {
    expect(isCollectible(inv({ status: "paid" }))).toBe(false);
    expect(isCollectible(inv({ status: "void" }))).toBe(false);
    expect(isCollectible(inv({ is_soft_deleted: true }))).toBe(false);
    expect(isCollectible(inv({ voided_at: "2026-09-02T00:00:00Z" }))).toBe(false);
    expect(isCollectible(inv({ balance: 0 }))).toBe(false);
  });
});

describe("compareCascadeOrder", () => {
  it("orders by period_start with nulls first, matching the cascade", () => {
    const noPeriod = inv({ id: "a", period_start: null });
    const early = inv({ id: "b", period_start: "2026-01-01" });
    expect(compareCascadeOrder(noPeriod, early)).toBeLessThan(0);
  });

  it("falls through to due_date, then created_at", () => {
    const a = inv({ id: "a", period_start: "2026-01-01", due_date: "2026-01-04" });
    const b = inv({ id: "b", period_start: "2026-01-01", due_date: "2026-01-10" });
    expect(compareCascadeOrder(a, b)).toBeLessThan(0);

    const c = inv({ id: "c", period_start: "2026-01-01", due_date: "2026-01-04", created_at: "2026-01-01T00:00:00Z" });
    const d = inv({ id: "d", period_start: "2026-01-01", due_date: "2026-01-04", created_at: "2026-01-02T00:00:00Z" });
    expect(compareCascadeOrder(c, d)).toBeLessThan(0);
  });
});

describe("selectArrearsInvoices", () => {
  const current = inv();
  const older1 = inv({ id: "o1", number: "INV-1", period_start: "2026-07-01", period_end: "2026-07-31", due_date: "2026-07-04", balance: 500 });
  const older2 = inv({ id: "o2", number: "INV-2", period_start: "2026-08-01", period_end: "2026-08-31", due_date: "2026-08-04", balance: 700 });
  const newer = inv({ id: "n1", number: "INV-3", period_start: "2026-10-01", due_date: "2026-10-04", balance: 900 });

  it("returns only strictly older collectible invoices, oldest first", () => {
    const got = selectArrearsInvoices(current, [newer, older2, current, older1]);
    expect(got.map((i) => i.id)).toEqual(["o1", "o2"]);
  });

  it("excludes the invoice itself and anything already settled", () => {
    const paidOld = inv({ id: "p", period_start: "2026-06-01", status: "paid", balance: 0 });
    const got = selectArrearsInvoices(current, [current, paidOld]);
    expect(got).toEqual([]);
  });

  it("returns nothing when this invoice is the oldest", () => {
    expect(selectArrearsInvoices(older1, [current, newer, older1])).toEqual([]);
  });
});

describe("buildArrearsBlock", () => {
  const current = inv({ balance: 600 });
  const arrears = [
    inv({ id: "o1", number: "INV-1", period_start: "2026-07-01", period_end: "2026-07-31", balance: 15000 }),
    inv({ id: "o2", number: "INV-2", period_start: "2026-08-01", period_end: "2026-08-31", balance: 200 }),
  ];

  it("is null when nothing is behind the invoice", () => {
    expect(buildArrearsBlock(current, [], null)).toBeNull();
  });

  it("shows current period, arrears and the instalment, and totals them", () => {
    const block = buildArrearsBlock(current, arrears, {
      kind: "pay_down",
      expected_amount: 50,
      expected_day: 25,
      expect_full_by_day: null,
      installments_per_period: null,
      status: "active",
    })!;
    expect(block.rows.map((r) => [r.label, r.amount])).toEqual([
      ["Current period", 600],
      ["Past due balance (see below)", 15200],
      ["Payment plan instalment due this month", 50],
    ]);
    expect(block.totalRow).toMatchObject({ label: "Total due this month", amount: 650 });
    expect(block.invoices).toHaveLength(2);
    expect(block.invoices[0]).toMatchObject({ number: "INV-1", balance: 15000 });
  });

  it("names no figure when the arrangement is 'whatever they can'", () => {
    const block = buildArrearsBlock(current, arrears, {
      kind: "pay_down",
      expected_amount: null,
      expected_day: 25,
      expect_full_by_day: null,
      installments_per_period: null,
      status: "active",
    })!;
    expect(block.rows).toHaveLength(2);
    expect(block.totalRow).toBeNull();
    expect(block.note).toMatch(/whatever amount you are able to send/i);
    expect(block.pastDueTotal).toBe(15200);
  });

  it("shows the arrears with no arrangement at all", () => {
    const block = buildArrearsBlock(current, arrears, null)!;
    expect(block.rows.map((r) => r.label)).toEqual([
      "Current period",
      "Past due balance (see below)",
    ]);
    expect(block.totalRow).toMatchObject({ label: "Total owed on this account", amount: 15800 });
  });

  it("never treats an agreed date as changing what is owed", () => {
    const block = buildArrearsBlock(current, arrears, {
      kind: "agreed_date",
      expected_amount: null,
      expected_day: 20,
      expect_full_by_day: null,
      installments_per_period: null,
      status: "active",
    })!;
    expect(block.rows).toHaveLength(2);
    expect(block.totalRow).toMatchObject({ amount: 15800 });
    expect(block.note).toMatch(/expected by the 20th/);
    expect(block.note).toMatch(/amount and the due date on this invoice are unchanged/i);
  });

  it("describes a split payment by its instalment count and clear-by day", () => {
    const block = buildArrearsBlock(current, arrears, {
      kind: "split_payment",
      expected_amount: null,
      expected_day: null,
      expect_full_by_day: 31,
      installments_per_period: 2,
      status: "active",
    })!;
    expect(block.note).toMatch(/2 instalments/);
    expect(block.note).toMatch(/by the 31st/);
  });

  it("ignores a plan that is no longer active", () => {
    const block = buildArrearsBlock(current, arrears, {
      kind: "pay_down",
      expected_amount: 50,
      expected_day: 25,
      expect_full_by_day: null,
      installments_per_period: null,
      status: "broken",
    })!;
    expect(block.rows).toHaveLength(2);
    expect(block.totalRow).toMatchObject({ label: "Total owed on this account" });
  });
});

describe("arrearsBlockHtml", () => {
  it("renders nothing for a null block", () => {
    expect(arrearsBlockHtml(null)).toBe("");
  });

  it("lists every past-due invoice behind the figure", () => {
    const block = buildArrearsBlock(
      inv({ balance: 600 }),
      [inv({ id: "o1", number: "INV-1", period_start: "2026-07-01", period_end: "2026-07-31", balance: 15000 })],
      { kind: "pay_down", expected_amount: 50, expected_day: 25, expect_full_by_day: null, installments_per_period: null, status: "active" },
    );
    const html = arrearsBlockHtml(block);
    expect(html).toContain("Total due this month");
    expect(html).toContain("$650.00");
    expect(html).toContain("INV-1");
    expect(html).toContain("$15,000.00");
  });
});

describe("ordinalDay", () => {
  it("handles the teens and the suffix cases", () => {
    expect(ordinalDay(1)).toBe("1st");
    expect(ordinalDay(2)).toBe("2nd");
    expect(ordinalDay(3)).toBe("3rd");
    expect(ordinalDay(11)).toBe("11th");
    expect(ordinalDay(12)).toBe("12th");
    expect(ordinalDay(13)).toBe("13th");
    expect(ordinalDay(21)).toBe("21st");
    expect(ordinalDay(31)).toBe("31st");
  });

  it("rejects anything outside 1–31", () => {
    expect(ordinalDay(0)).toBeNull();
    expect(ordinalDay(32)).toBeNull();
    expect(ordinalDay(null)).toBeNull();
  });
});

describe("same company rule (cascade, 2026-12-16)", () => {
  const base = { number: null, period_end: null, due_date: null, created_at: null, status: "open" };
  const cur = { ...base, id: "cur", period_start: "2026-12-01", balance: 100, llc_id: "LLC-1" };
  const same = { ...base, id: "a", period_start: "2026-10-01", balance: 50, llc_id: "LLC-1" };
  const other = { ...base, id: "b", period_start: "2026-09-01", balance: 70, llc_id: "LLC-2" };
  const unknown = { ...base, id: "c", period_start: "2026-08-01", balance: 30 };
  const writeOff = { ...base, id: "d", period_start: "2026-07-01", balance: 30, llc_id: "LLC-1", status: "write_off" };
  it("keeps the paid invoice's company only, and leaves rows read without llc_id alone", () => {
    const ids = selectArrearsInvoices(cur as any, [same, other, unknown, writeOff] as any[]).map((i) => i.id);
    expect(ids).toEqual(["c", "a"]);
    expect(sameCompany(other as any, cur as any)).toBe(false);
    expect(sameCompany({ ...same, llc_id: null } as any, { ...cur, llc_id: null } as any)).toBe(true);
  });
});
