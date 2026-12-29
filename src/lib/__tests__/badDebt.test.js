import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { isBadDebtInvoice, badDebtWriteOffAmount } from "@/lib/badDebt";

describe("bad debt report rules", () => {
  it("counts a partial write-off on a paid invoice at the written-off part only", () => {
    const inv = { status: "paid", total: 3742, amount_paid: 1242, write_offs_applied: 2500, balance: 0 };
    expect(isBadDebtInvoice(inv)).toBe(true);
    expect(badDebtWriteOffAmount(inv)).toBe(2500);
  });
  it("counts a full write-off with status write_off", () => {
    const inv = { status: "write_off", total: 1800, write_offs_applied: 1800 };
    expect(isBadDebtInvoice(inv)).toBe(true);
    expect(badDebtWriteOffAmount(inv)).toBe(1800);
  });
  it("falls back to the total for old write-offs with no write_offs_applied", () => {
    expect(badDebtWriteOffAmount({ status: "write_off", total: 950, write_offs_applied: 0 })).toBe(950);
    expect(badDebtWriteOffAmount({ invoice_type: "credit_memo", credit_reason: "bad_debt_write_off", total: -400 })).toBe(400);
    expect(isBadDebtInvoice({ invoice_type: "credit_memo", credit_reason: "bad_debt_write_off", total: -400 })).toBe(true);
  });
  it("leaves out ordinary invoices", () => {
    expect(isBadDebtInvoice({ status: "paid", total: 3000, write_offs_applied: 0 })).toBe(false);
    expect(isBadDebtInvoice({ status: "credit_memo", credit_reason: "other", total: -50 })).toBe(false);
    expect(isBadDebtInvoice(null)).toBe(false);
  });
  it("the report uses these rules, not the invoice total", () => {
    const src = readFileSync("src/pages/FinanceReports.jsx", "utf8");
    expect(src).toContain("isBadDebtInvoice(i)");
    expect(src).toContain("writeoff_amount: badDebtWriteOffAmount(i)");
    expect(src).not.toContain("writeoff_amount: i.total");
  });
});
