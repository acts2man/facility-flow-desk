import { describe, it, expect } from "vitest";
import { selectArrearsInvoices, buildArrearsBlock, arrearsBlockHtml } from "../invoiceArrears.ts";

// Linda's real September invoice against her real open ledger (read from the
// live database on 2026-09-03, then frozen here). The point of this test is the
// FIGURES: $650 current, $15,200 behind, and the arrangement changing when she
// is chased without changing a cent of what she owes.
const rows = [
  ["1151092", "2024-05-01", "2024-05-31", "2024-05-05", 1600],
  ["1151099", "2024-06-01", "2024-06-30", "2024-06-04", 1300],
  ["1151109-LM", "2024-07-01", "2024-07-31", "2024-07-05", 1600],
  ["1151116", "2024-08-01", "2024-08-30", "2024-08-04", 1600],
  ["1151121", "2024-09-01", "2024-09-30", "2024-09-04", 1600],
  ["1151131", "2024-11-01", "2024-11-30", "2024-11-02", 850],
  ["1151143", "2024-12-01", "2024-12-31", "2024-12-05", 1600],
  ["1151153", "2025-01-01", "2025-01-31", "2025-01-02", 1600],
  ["1151079", "2026-04-01", "2026-04-30", "2024-04-04", 550],
  ["1151316", "2026-06-01", "2026-06-30", "2026-06-04", 1600],
  ["LLC0011-INV-2026-0003", "2026-07-01", "2026-07-31", "2026-07-19", 650],
  ["LLC0011-INV-2026-0013", "2026-08-01", "2026-08-31", "2026-08-04", 650],
  ["LLC0011-INV-2026-0023", "2026-09-01", "2026-09-30", "2026-09-04", 650],
].map(([number, period_start, period_end, due_date, balance], i) => ({
  id: `inv-${i}`,
  number: String(number),
  period_start: String(period_start),
  period_end: String(period_end),
  due_date: String(due_date),
  created_at: `${period_start}T00:00:00Z`,
  balance: Number(balance),
  status: "open",
  is_soft_deleted: false,
  voided_at: null,
}));

const september = rows[rows.length - 1];

describe("Linda's September invoice", () => {
  const arrears = selectArrearsInvoices(september, rows);

  it("finds all twelve earlier unpaid months, oldest first", () => {
    expect(arrears).toHaveLength(12);
    expect(arrears[0].number).toBe("1151092");
    expect(arrears[arrears.length - 1].number).toBe("LLC0011-INV-2026-0013");
  });

  it("carries $15,200 behind a $650 current period", () => {
    const block = buildArrearsBlock(september, arrears, {
      kind: "agreed_date",
      expected_amount: null,
      expected_day: 20,
      expect_full_by_day: null,
      installments_per_period: null,
      status: "active",
    })!;
    expect(block.currentAmount).toBe(650);
    expect(block.pastDueTotal).toBe(15200);
    // The agreed date moves when she is chased, never what she owes.
    expect(block.totalRow).toMatchObject({ label: "Total owed on this account", amount: 15850 });
    expect(block.note).toMatch(/expected by the 20th/);
  });

  it("names every past-due invoice in the emailed body", () => {
    const html = arrearsBlockHtml(buildArrearsBlock(september, arrears, null));
    for (const inv of arrears) expect(html).toContain(inv.number);
    expect(html).toContain("$15,200.00");
  });
});

describe("a pay-down instalment on the same ledger", () => {
  it("asks for the period plus the instalment, and no more", () => {
    const block = buildArrearsBlock(september, selectArrearsInvoices(september, rows), {
      kind: "pay_down",
      expected_amount: 25,
      expected_day: 25,
      expect_full_by_day: null,
      installments_per_period: null,
      status: "active",
    })!;
    expect(block.totalRow).toMatchObject({ label: "Total due this month", amount: 675 });
    // The arrears are shown, not charged: the total asked for is the period plus
    // the agreed instalment, never the period plus the whole balance.
    expect(block.totalRow!.amount).toBeLessThan(block.currentAmount + block.pastDueTotal);
  });
});
