import { describe, it, expect } from "vitest";
import {
  invoiceServiceMonth,
  checkNumberLabel,
  classifyPayment,
  invoiceBalance,
  invoiceStatus,
  isBilledInArrears,
  returnedCheckDate,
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
  it("treats a REINSTATED payment as visible even when is_soft_deleted is stale", () => {
    // Real case: an intercompany check erroneously voided during cleanup, then
    // reinstated. is_soft_deleted stays true but the last marker is Reinstated.
    const c = classifyPayment({
      is_soft_deleted: true,
      reference_number: "ICT CHK1006500 1039-EH Harrison",
      notes: "Intercompany transfer LLC-0010 → LLC-0013. Applied to invoice #1039-EH. [Reinstated 2026-07-09 by Nina Johnson: valid ICT — check #1006500 ($3,751) cleared; was erroneously voided during cleanup.]",
    });
    expect(c.visible).toBe(true);
    expect(c.returned).toBe(false);
    expect(c.checkLabel).toBe("Check 1006500");
  });
  it("honors the LAST lifecycle marker (void after reinstate → hidden)", () => {
    const c = classifyPayment({
      is_soft_deleted: false,
      notes: "[Reinstated 2026-07-01 by x: back]\n[VOIDED 2026-07-05 by x: duplicate]",
    });
    expect(c.visible).toBe(false);
  });
});

describe("checkNumberLabel — messy real references", () => {
  it("recovers a full check number from the notes when the reference is truncated", () => {
    // The returned check's reference was stored as "6686"; the notes carry #1006686.
    expect(checkNumberLabel({
      reference_number: "6686",
      notes: '[VOIDED 2026-07-09 by Nina Johnson: check #1006686 ($749) returned unpaid (bounced) 07/06/2026]',
    })).toBe("Check 1006686");
  });
  it("strips zero-padding on ICT-adjacent references", () => {
    expect(checkNumberLabel({ reference_number: "0001006733" })).toBe("Check 1006733");
  });
  it("does not scavenge unrelated digits (invoice #1039) from the reference", () => {
    expect(checkNumberLabel({ reference_number: "ICT CHK1006500 1039-EH Harrison" })).toBe("Check 1006500");
  });
});

describe("returnedCheckDate", () => {
  it("prefers the explicit MM/DD/YYYY return date in the reason", () => {
    expect(returnedCheckDate({
      notes: '[VOIDED 2026-07-09 by Nina Johnson: check #1006686 returned unpaid (bounced) 07/06/2026]',
    })).toBe("2026-07-06");
  });
  it("falls back to the [VOIDED <ISO>] timestamp", () => {
    expect(returnedCheckDate({ notes: "[VOIDED 2026-07-06T00:00:00Z by admin: check returned]" })).toBe("2026-07-06");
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

// Edward Harrison fixture — mirrors the REAL production data that exposed the
// bugs: 2025 history (must be scoped out), an intercompany check that was
// erroneously voided then REINSTATED (is_soft_deleted stays true), voided
// originals replaced by ICT re-applications dated on the internal transfer day,
// and a returned check whose reference was truncated to "6686".
function harrisonFixture() {
  const invoices = [
    // 2025 history — scoped out of a 2026 statement.
    { id: "y25a", number: "100845(81)-EH", period_start: "2025-06-01", date: "2025-05-20", total: 2500, amount_paid: 2500, status: "paid" },
    { id: "y25b", number: "100845(260)-EH", period_start: "2025-12-01", date: "2025-11-20", total: 2500, amount_paid: 2500, status: "paid" },
    // 2026 statement year.
    { id: "jan", number: "1179-EH", period_start: "2026-01-01", date: "2026-07-03", total: 4500, amount_paid: 0, status: "open" },
    { id: "feb", number: "1039-EH", period_start: "2026-02-01", date: "2026-01-20", total: 4500, amount_paid: 4500, status: "paid" },
    { id: "mar", number: "1057-EH", period_start: "2026-03-01", date: "2026-02-20", total: 4500, amount_paid: 4500, status: "paid" },
    { id: "apr", number: "1081-EH", period_start: "2026-04-01", date: "2026-03-20", total: 4500, amount_paid: 3751, status: "open" },
    { id: "may", number: "1123-EH", period_start: "2026-05-01", date: "2026-04-20", total: 4500, amount_paid: 3751, status: "open" },
    { id: "jun", number: "1133-EH", period_start: "2026-06-01", date: "2026-05-20", total: 4500, amount_paid: 3751, status: "open" },
    { id: "jul", number: "1178-EH", period_start: "2026-07-01", date: "2026-06-20", total: 4500, amount_paid: 4500, status: "paid" },
  ];
  const payments = [
    // 2025 history payment — scoped out.
    { id: "y25p", invoice_id: "y25a", payment_date: "2025-06-02", reference_number: "1006068", amount: 2500, notes: "Check #1006068. QB history import." },
    // Feb — original mis-deposits (hidden) + their ICT re-applications.
    { id: "feb500-orig", invoice_id: "feb", payment_date: "2026-02-05", reference_number: "001006500", amount: 3751, is_soft_deleted: true, notes: "Short Paid\n[VOIDED 2026-07-08T21:53:17.688Z by Nina Johnson: paid to wrong bank acct need to do an ICT]" },
    { id: "feb501-orig", invoice_id: "feb", payment_date: "2026-02-05", reference_number: "0001006501", amount: 749, notes: "[VOIDED 2026-07-09 by Nina Johnson: duplicate — original mis-deposit of check #1006501 ($749)]" },
    // The reinstated ICT — is_soft_deleted stale-true, dated on the ICT day.
    { id: "feb500-ict", invoice_id: "feb", payment_date: "2026-07-08", reference_number: "ICT CHK1006500 1039-EH Harrison", amount: 3751, method: "intercompany", is_soft_deleted: true, notes: "Intercompany transfer. Applied to invoice #1039-EH. [Reinstated 2026-07-09 by Nina Johnson: valid ICT — check #1006500 ($3,751) cleared; was erroneously voided during cleanup.]" },
    { id: "feb501-ict", invoice_id: "feb", payment_date: "2026-07-09", reference_number: "ICT CHK1006501 1039-EH Harrison", amount: 749, method: "intercompany", notes: "Intercompany transfer. Applied to invoice #1039-EH." },
    // Mar — original $749 voided (ICT), $3,751 direct + ICT $749.
    { id: "mar542-orig", invoice_id: "mar", payment_date: "2026-03-05", reference_number: "0001006542", amount: 749, is_soft_deleted: true, notes: "[VOIDED 2026-07-09T14:33:18.819Z by Nina Johnson: ICT]" },
    { id: "mar541", invoice_id: "mar", payment_date: "2026-03-05", reference_number: "1006541", amount: 3751, notes: "Check #1006541. Applied to 1057-EH." },
    { id: "mar542-ict", invoice_id: "mar", payment_date: "2026-07-09", reference_number: "ICT CHK1006542 1057-EH Harrison", amount: 749, method: "intercompany", notes: "Intercompany transfer. Applied to invoice #1057-EH." },
    // Apr, May.
    { id: "apr586", invoice_id: "apr", payment_date: "2026-05-06", reference_number: "1006586", amount: 3751, notes: "Check #1006586. Applied to 1081-EH." },
    { id: "may640", invoice_id: "may", payment_date: "2026-05-06", reference_number: "1006640", amount: 3751, notes: "Check #1006640. Applied to 1123-EH." },
    // Jun — original $3,751 voided (ICT) + ICT $3,751; returned $749 (ref truncated to 6686) + its voided ICT twin.
    { id: "jun685-orig", invoice_id: "jun", payment_date: "2026-06-01", reference_number: "001006685", amount: 3751, is_soft_deleted: true, notes: "check cancelled\n[VOIDED 2026-07-09T14:32:27.719Z by Nina Johnson: ICT]" },
    { id: "jun685-ict", invoice_id: "jun", payment_date: "2026-07-09", reference_number: "ICT CHK1006685 1133-EH Harrison", amount: 3751, method: "intercompany", notes: "Intercompany transfer. Applied to invoice #1133-EH." },
    { id: "jun686-ret", invoice_id: "jun", payment_date: "2026-06-01", reference_number: "6686", amount: 749, notes: '[VOIDED 2026-07-09 by Nina Johnson: check #1006686 ($749) returned unpaid (bounced) 07/06/2026 — "DEPOSITED ITEM RETN UNPAID". Replacement check pending. Applies to 1133-EH.]' },
    { id: "jun686-ict", invoice_id: "jun", payment_date: "2026-07-08", reference_number: "ICT CHK1006686 1133-EH Harrison", amount: 749, method: "intercompany", is_soft_deleted: true, notes: "Intercompany transfer. Applied to invoice #1133-EH.\n[VOIDED 2026-07-09T14:32:43.135Z by Nina Johnson: ICT]" },
    // Jul — two direct checks + a wrong-invoice dup (hidden).
    { id: "jul733", invoice_id: "jul", payment_date: "2026-07-01", reference_number: "0001006733", amount: 3751, notes: "" },
    { id: "jul735", invoice_id: "jul", payment_date: "2026-07-01", reference_number: "0001006735", amount: 749, notes: "" },
    { id: "jul685-dup", invoice_id: "jul", payment_date: "2026-07-01", reference_number: "001006685", amount: 3751, is_soft_deleted: true, notes: "[VOIDED 2026-07-07T19:53:16.137Z by Desiree Morales: posted to the wrong invoice]" },
  ];
  return { invoices, payments };
}

const YEAR = { year: 2026 };

describe("outstandingByMonth", () => {
  it("lists one row per non-void invoice with a balance, sorted ascending, with data-driven notes", () => {
    // (drive it through the year-scoped builder so 2025 is excluded)
    const { invoices, payments } = harrisonFixture();
    const rows = buildAccountStatement(invoices, payments, YEAR).outstanding;
    expect(rows.map(r => r.month)).toEqual(["January 2026", "April 2026", "May 2026", "June 2026"]);
    expect(rows.map(r => r.balance)).toEqual([4500, 749, 749, 749]);
    // January is billed in arrears; June's shortfall is a returned check.
    expect(rows.find(r => r.month === "January 2026").note).toBe("billed in arrears");
    expect(rows.find(r => r.month === "June 2026").note).toBe("replacement check pending");
    // Fully-paid months never appear.
    expect(rows.some(r => r.month === "February 2026")).toBe(false);
    expect(rows.some(r => r.month === "July 2026")).toBe(false);
  });

  it("standalone helper filters void + zero-balance invoices", () => {
    const rows = outstandingByMonth(
      [
        { id: "a", period_start: "2026-01-01", total: 100, amount_paid: 0, status: "open" },
        { id: "b", period_start: "2026-02-01", total: 100, amount_paid: 100, status: "paid" },
        { id: "c", period_start: "2026-03-01", total: 100, amount_paid: 0, status: "void" },
      ],
      [],
    );
    expect(rows.map(r => r.month)).toEqual(["January 2026"]);
  });
});

describe("buildAccountStatement", () => {
  it("scopes to the statement year — 2025 history is excluded", () => {
    const { invoices, payments } = harrisonFixture();
    const s = buildAccountStatement(invoices, payments, YEAR);
    expect(s.charges).toHaveLength(7);
    expect(s.charges.map(c => c.description)).toEqual([
      "January 2026", "February 2026", "March 2026", "April 2026", "May 2026", "June 2026", "July 2026",
    ]);
    expect(s.payments.some(p => p.reference === "Check 1006068")).toBe(false);
  });

  it("keeps the reinstated intercompany check visible and never merges distinct checks", () => {
    const { invoices, payments } = harrisonFixture();
    const s = buildAccountStatement(invoices, payments, YEAR);
    const refs = s.payments.filter(p => !p.returned).map(p => p.reference);
    // The reinstated Feb $3,751 check is present (the balance bug).
    expect(refs).toContain("Check 1006500");
    // Its distinct sibling is a separate row.
    expect(refs).toContain("Check 1006501");
    // Exactly six $3,751 checks appear — Feb, Mar, Apr, May, Jun, Jul.
    const bigChecks = s.payments.filter(p => !p.returned && p.amount === 3751);
    expect(bigChecks).toHaveLength(6);
    expect(bigChecks.map(p => p.appliedTo)).toEqual([
      "February 2026", "March 2026", "April 2026", "May 2026", "June 2026", "July 2026",
    ]);
  });

  it("shows an intercompany check on the date the check was received, not the ICT date", () => {
    const { invoices, payments } = harrisonFixture();
    const s = buildAccountStatement(invoices, payments, YEAR);
    const feb500 = s.payments.find(p => p.reference === "Check 1006500");
    expect(feb500.date).toBe("2026-02-05"); // original deposit date, not 2026-07-08
  });

  it("shows the returned check as a reversal excluded from Total Payments Applied", () => {
    const { invoices, payments } = harrisonFixture();
    const s = buildAccountStatement(invoices, payments, YEAR);
    const returned = s.payments.filter(p => p.returned);
    expect(returned).toHaveLength(1);
    expect(returned[0].reference).toBe("Check 1006686");
    expect(returned[0].appliedTo).toBe("June 2026");
    expect(returned[0].returnedDate).toBe("2026-07-06");
    // Returned rows are appended after the applied rows.
    expect(s.payments[s.payments.length - 1].returned).toBe(true);
  });

  it("computes the correct totals for the real statement", () => {
    const { invoices, payments } = harrisonFixture();
    const { totals } = buildAccountStatement(invoices, payments, YEAR);
    expect(totals.totalCharges).toBe(31500);
    expect(totals.totalPaymentsApplied).toBe(24753);
    expect(totals.balanceDue).toBe(6747);
  });

  it("Outstanding-by-Month rows always sum to Balance Due", () => {
    const { invoices, payments } = harrisonFixture();
    const s = buildAccountStatement(invoices, payments, YEAR);
    const sum = s.outstanding.reduce((acc, r) => acc + r.balance, 0);
    expect(sum).toBe(s.totals.balanceDue);
    expect(sum).toBe(6747);
  });
});
