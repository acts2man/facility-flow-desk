import { describe, it, expect } from "vitest";
import {
  invoiceServiceMonth,
  checkNumberLabel,
  classifyPayment,
  invoiceBalance,
  invoiceStatus,
  isBilledInArrears,
  outstandingByMonth,
  buildAccountStatement,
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
  it("extracts the check number from an intercompany 'ICT CHK' reference", () => {
    expect(checkNumberLabel({ method: "intercompany", reference_number: "ICT CHK0001234" })).toBe("Check 1234");
    expect(checkNumberLabel({ reference_number: "ICT CHK1006500 1039-EH Harrison" })).toBe("Check 1006500");
  });
  it("strips non-digits and leading zeros from a normal reference", () => {
    expect(checkNumberLabel({ reference_number: "0001234" })).toBe("Check 1234");
    expect(checkNumberLabel({ reference_number: "Check #1234" })).toBe("Check 1234");
  });
  it("keeps two distinct checks as two distinct labels (never merges)", () => {
    expect(checkNumberLabel({ reference_number: "ICT CHK1006500 1039-EH Harrison" }))
      .not.toBe(checkNumberLabel({ reference_number: "ICT CHK1006501 1039-EH Harrison" }));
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

describe("invoiceBalance", () => {
  it("is total minus amount_paid", () => {
    expect(invoiceBalance({ total: 4500, amount_paid: 0 })).toBe(4500);
    expect(invoiceBalance({ total: 4500, amount_paid: 3751 })).toBe(749);
    expect(invoiceBalance({ total: 4500, amount_paid: 4500 })).toBe(0);
  });
  it("treats missing fields as 0", () => {
    expect(invoiceBalance({})).toBe(0);
  });
});

describe("invoiceStatus", () => {
  it("is Paid when the balance is cleared", () => {
    expect(invoiceStatus({ total: 4500, amount_paid: 4500 })).toBe("Paid");
    expect(invoiceStatus({ total: 4500, amount_paid: 5000 })).toBe("Paid");
  });
  it("is Partial when some but not all is paid", () => {
    expect(invoiceStatus({ total: 4500, amount_paid: 3751 })).toBe("Partial");
  });
  it("is Open when nothing is paid", () => {
    expect(invoiceStatus({ total: 4500, amount_paid: 0 })).toBe("Open");
    expect(invoiceStatus({ total: 4500 })).toBe("Open");
  });
});

describe("isBilledInArrears", () => {
  it("is true when billed in a later month than the service month", () => {
    expect(isBilledInArrears({ period_start: "2026-01-01", date: "2026-07-03" })).toBe(true);
  });
  it("is false when billed in advance or in the same month", () => {
    expect(isBilledInArrears({ period_start: "2026-02-01", date: "2026-01-20" })).toBe(false);
    expect(isBilledInArrears({ period_start: "2026-02-01", date: "2026-02-15" })).toBe(false);
  });
});

// Edward Harrison fixture — the real statement that exposed the balance bug.
// Seven monthly $4,500 charges; two distinct checks per some months; one
// returned check for June.
function harrisonFixture() {
  const invoices = [
    { id: "jan", number: "1179-EH", period_start: "2026-01-01", date: "2026-07-03", total: 4500, amount_paid: 0, status: "open" },
    { id: "feb", number: "1039-EH", period_start: "2026-02-01", date: "2026-01-20", total: 4500, amount_paid: 4500, status: "paid" },
    { id: "mar", number: "1057-EH", period_start: "2026-03-01", date: "2026-02-20", total: 4500, amount_paid: 4500, status: "paid" },
    { id: "apr", number: "1081-EH", period_start: "2026-04-01", date: "2026-03-20", total: 4500, amount_paid: 3751, status: "open" },
    { id: "may", number: "1123-EH", period_start: "2026-05-01", date: "2026-04-20", total: 4500, amount_paid: 3751, status: "open" },
    { id: "jun", number: "1133-EH", period_start: "2026-06-01", date: "2026-05-20", total: 4500, amount_paid: 3751, status: "open" },
    { id: "jul", number: "1178-EH", period_start: "2026-07-01", date: "2026-06-20", total: 4500, amount_paid: 4500, status: "paid" },
    { id: "void", number: "9999-EH", period_start: "2026-04-01", date: "2026-04-01", total: 4500, amount_paid: 0, status: "void" },
  ];
  const payments = [
    { id: "p1", invoice_id: "feb", payment_date: "2026-02-05", reference_number: "ICT CHK1006500 1039-EH Harrison", amount: 3751, notes: "" },
    { id: "p2", invoice_id: "feb", payment_date: "2026-02-05", reference_number: "ICT CHK1006501 1039-EH Harrison", amount: 749, notes: "" },
    { id: "p3", invoice_id: "mar", payment_date: "2026-03-05", reference_number: "1006541", amount: 3751, notes: "" },
    { id: "p4", invoice_id: "mar", payment_date: "2026-03-05", reference_number: "1006542", amount: 749, notes: "" },
    { id: "p5", invoice_id: "apr", payment_date: "2026-05-06", reference_number: "1006586", amount: 3751, notes: "" },
    { id: "p6", invoice_id: "may", payment_date: "2026-05-06", reference_number: "1006640", amount: 3751, notes: "" },
    { id: "p7", invoice_id: "jun", payment_date: "2026-06-01", reference_number: "1006685", amount: 3751, notes: "" },
    { id: "p8", invoice_id: "jul", payment_date: "2026-07-01", reference_number: "1006733", amount: 3751, notes: "" },
    { id: "p9", invoice_id: "jul", payment_date: "2026-07-01", reference_number: "1006735", amount: 749, notes: "" },
    // A returned check against June — hidden as an applied payment, shown as a reversal.
    { id: "p10", invoice_id: "jun", payment_date: "2026-06-01", reference_number: "1006686", amount: 749, is_soft_deleted: true, notes: "[VOIDED 2026-07-06T00:00:00Z by admin: check returned unpaid]" },
    // An internal void (wrong invoice) — must never appear.
    { id: "p11", invoice_id: "jan", payment_date: "2026-03-01", reference_number: "1006400", amount: 100, is_soft_deleted: true, notes: "[VOIDED 2026-03-02T00:00:00Z by admin: posted to wrong invoice]" },
  ];
  return { invoices, payments };
}

describe("outstandingByMonth", () => {
  it("lists one row per non-void invoice with a balance, sorted ascending, with data-driven notes", () => {
    const { invoices, payments } = harrisonFixture();
    const rows = outstandingByMonth(invoices, payments);
    expect(rows.map(r => r.month)).toEqual(["January 2026", "April 2026", "May 2026", "June 2026"]);
    expect(rows.map(r => r.balance)).toEqual([4500, 749, 749, 749]);
    // January is billed in arrears; June's shortfall is a returned check.
    expect(rows.find(r => r.month === "January 2026").note).toBe("billed in arrears");
    expect(rows.find(r => r.month === "June 2026").note).toBe("replacement check pending");
    // Fully-paid and void months never appear.
    expect(rows.some(r => r.month === "February 2026")).toBe(false);
    expect(rows.some(r => r.month === "July 2026")).toBe(false);
  });
});

describe("buildAccountStatement", () => {
  it("excludes void invoices and never merges two distinct checks", () => {
    const { invoices, payments } = harrisonFixture();
    const s = buildAccountStatement(invoices, payments);

    // No void charge; seven real charges, sorted by service month.
    expect(s.charges).toHaveLength(7);
    expect(s.charges.map(c => c.description)).toEqual([
      "January 2026", "February 2026", "March 2026", "April 2026", "May 2026", "June 2026", "July 2026",
    ]);

    // Two distinct February checks are two separate visible rows.
    const refs = s.payments.filter(p => !p.returned).map(p => p.reference);
    expect(refs).toContain("Check 1006500");
    expect(refs).toContain("Check 1006501");
    // The internal-void payment is dropped entirely.
    expect(s.payments.some(p => p.reference === "Check 1006400")).toBe(false);
  });

  it("shows the returned check as a reversal excluded from Total Payments Applied", () => {
    const { invoices, payments } = harrisonFixture();
    const s = buildAccountStatement(invoices, payments);
    const returned = s.payments.filter(p => p.returned);
    expect(returned).toHaveLength(1);
    expect(returned[0].reference).toBe("Check 1006686");
    expect(returned[0].appliedTo).toBe("June 2026");
    expect(returned[0].returnedDate).toBe("2026-07-06");
    // Returned rows are appended after the applied rows.
    expect(s.payments[s.payments.length - 1].returned).toBe(true);
  });

  it("computes totals as Charges − Payments Applied", () => {
    const { invoices, payments } = harrisonFixture();
    const { totals } = buildAccountStatement(invoices, payments);
    expect(totals.totalCharges).toBe(31500);
    expect(totals.totalPaymentsApplied).toBe(24753);
    expect(totals.balanceDue).toBe(6747);
  });

  it("Outstanding-by-Month rows always sum to Balance Due", () => {
    const { invoices, payments } = harrisonFixture();
    const s = buildAccountStatement(invoices, payments);
    const sum = s.outstanding.reduce((acc, r) => acc + r.balance, 0);
    expect(sum).toBe(s.totals.balanceDue);
    expect(sum).toBe(6747);
  });
});
