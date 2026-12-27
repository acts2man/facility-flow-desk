import { describe, it, expect } from "vitest";
import { buildAccountStatement, classifyPayment } from "@/lib/statementDisplay";
import { generateStatementPdf } from "@/lib/statementPdfGenerator";

// A bounced check recorded only by setting accounting_payment.status = 'returned'
// (no [VOIDED] marker, not soft-deleted) must show as a reversal and must not
// count as paid. Before this, the statement read it as a normal payment and the
// replacement check beside it was counted twice.

const FAC = "fac-1";
const inv = (over) => ({
  facility_id: FAC,
  date: "2026-09-01",
  period_start: "2026-09-01",
  period_end: "2026-09-30",
  invoice_type: "standard",
  status: "paid",
  credits_applied: 0,
  write_offs_applied: 0,
  ...over,
});
const pay = (over) => ({ method: "check", notes: "", status: "completed", is_soft_deleted: false, ...over });

const bounced = pay({
  id: "p1",
  invoice_id: "a",
  amount: 1398.07,
  reference_number: "2929143",
  payment_date: "2026-08-26",
  status: "returned",
  notes: "RETURNED: the deposit was charged back on 08/31/2026. Replaced by payment ref 2938053 on 09/01/2026.",
});
const replacement = pay({ id: "p2", invoice_id: "a", amount: 1398.07, reference_number: "2938053", payment_date: "2026-09-01" });

describe("payment with status 'returned'", () => {
  it("is classified as a visible returned check", () => {
    expect(classifyPayment(bounced)).toEqual({ visible: true, returned: true, checkLabel: "Check 2929143" });
  });

  it("is not counted as paid; the replacement is", () => {
    const invoices = [inv({ id: "a", number: "0096", total: 1398.07, amount_paid: 1398.07 })];
    const s = buildAccountStatement(invoices, [bounced, replacement], { year: 2026 });
    expect(s.totals.totalPaymentsApplied).toBe(1398.07);
    expect(s.totals.balanceDue).toBe(0);
    const rows = s.sections[0].payments;
    expect(rows).toHaveLength(2);
    const r = rows.find((x) => x.id === "p1");
    expect(r.returned).toBe(true);
    expect(r.returnedDate).toBe("2026-08-31");
  });

  it("a later [Reinstated] marker makes it a normal payment again", () => {
    const c = classifyPayment({ ...bounced, notes: bounced.notes + "\n[Reinstated 2026-09-02 by x: check cleared]" });
    expect(c).toEqual({ visible: true, returned: false, checkLabel: "Check 2929143" });
  });

  it("a [VOIDED] marker still decides: duplicate void hidden, returned void shown", () => {
    expect(classifyPayment({ ...bounced, is_soft_deleted: true, notes: "[VOIDED 2026-09-01 by x: duplicate]" }).visible).toBe(false);
    expect(classifyPayment({ ...bounced, is_soft_deleted: true, notes: "[VOIDED 2026-09-01 by x: returned unpaid]" }).returned).toBe(true);
  });

  it("other statuses are unchanged (reversed + soft-deleted stays hidden; completed stays a payment)", () => {
    expect(classifyPayment(pay({ status: "reversed", is_soft_deleted: true, notes: "[AMOUNT EDIT old=1 new=2]" })).visible).toBe(false);
    expect(classifyPayment(replacement)).toEqual({ visible: true, returned: false, checkLabel: "Check 2938053" });
  });

  it("the PDF prints it as returned unpaid", () => {
    const invoices = [inv({ id: "a", number: "0096", total: 1398.07, amount_paid: 1398.07 })];
    const statement = buildAccountStatement(invoices, [bounced, replacement], { year: 2026 });
    const doc = generateStatementPdf({ resident: { first_name: "A", last_name: "B" }, statementDate: "2026-12-27", statement });
    expect(doc.output()).toContain("Returned unpaid");
  });
});
