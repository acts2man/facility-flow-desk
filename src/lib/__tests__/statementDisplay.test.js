import { describe, it, expect } from "vitest";
import {
  invoiceServiceMonth,
  checkNumberLabel,
  classifyPayment,
} from "@/lib/statementDisplay";

describe("invoiceServiceMonth", () => {
  it("formats period_start as 'Month YYYY'", () => {
    expect(invoiceServiceMonth({ period_start: "2026-02-01" })).toBe("February 2026");
  });
  it("uses the month of period_start, not the invoice date", () => {
    expect(invoiceServiceMonth({ period_start: "2026-02-15", date: "2026-03-01" })).toBe("February 2026");
  });
  it("falls back to date, then em dash", () => {
    expect(invoiceServiceMonth({ date: "2026-05-10" })).toBe("May 2026");
    expect(invoiceServiceMonth({})).toBe("—");
    expect(invoiceServiceMonth({ period_start: "not-a-date" })).toBe("—");
  });
});

describe("checkNumberLabel", () => {
  it("collapses an intercompany 'ICT CHK' reference to the plain check number", () => {
    expect(checkNumberLabel({ method: "intercompany", reference_number: "ICT CHK0001234" })).toBe("Check 1234");
    expect(checkNumberLabel({ reference_number: "ICT CHK0001234" })).toBe("Check 1234");
  });
  it("strips non-digits and leading zeros from a normal reference", () => {
    expect(checkNumberLabel({ reference_number: "0001234" })).toBe("Check 1234");
    expect(checkNumberLabel({ reference_number: "Check #1234" })).toBe("Check 1234");
  });
  it("a mis-deposited check and its intercompany re-application collapse to the SAME label", () => {
    const original = { reference_number: "1234" };
    const reapplied = { method: "intercompany", reference_number: "ICT CHK0001234" };
    expect(checkNumberLabel(original)).toBe(checkNumberLabel(reapplied));
  });
  it("degrades to 'Check' when no number can be derived", () => {
    expect(checkNumberLabel({ reference_number: "" })).toBe("Check");
    expect(checkNumberLabel({ method: "intercompany", reference_number: "ICT CHK" })).toBe("Check");
  });
});

describe("classifyPayment", () => {
  it("shows a normal payment", () => {
    const c = classifyPayment({ reference_number: "1234", notes: "posted" });
    expect(c.visible).toBe(true);
    expect(c.returned).toBe(false);
    expect(c.checkLabel).toBe("Check 1234");
  });
  it("hides an internal void", () => {
    const c = classifyPayment({ is_soft_deleted: true, notes: "orig\n[VOIDED 2026-01-01T00:00:00Z by admin: wrong invoice]" });
    expect(c.visible).toBe(false);
  });
  it("keeps a returned/bounced/unpaid check visible as a reversal", () => {
    for (const reason of ["returned", "bounced", "unpaid item"]) {
      const c = classifyPayment({
        is_soft_deleted: true,
        reference_number: "0000555",
        notes: `[VOIDED 2026-01-01T00:00:00Z by admin: check ${reason}]`,
      });
      expect(c.visible).toBe(true);
      expect(c.returned).toBe(true);
      expect(c.checkLabel).toBe("Check 555");
    }
  });
  it("does not treat a live payment mentioning 'return' as a returned check", () => {
    const c = classifyPayment({ reference_number: "10", notes: "return address updated" });
    expect(c.visible).toBe(true);
    expect(c.returned).toBe(false);
  });
});
