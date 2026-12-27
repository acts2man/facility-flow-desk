import { describe, it, expect } from "vitest";
import {
  buildAccountStatement,
  invoiceBalance,
  invoiceStatus,
  invoiceWriteOff,
  invoiceCreditsApplied,
  outstandingByMonth,
} from "@/lib/statementDisplay";
import { generateStatementPdf } from "@/lib/statementPdfGenerator";

// A statement's Balance Due must equal what the invoices say is owed:
//   total − amount_paid − credits_applied − write_offs_applied
// A written-off part is not owed, so it is shown as its own line and taken off.

const FAC = "fac-1";
const inv = (over) => ({
  id: over.id,
  number: over.number || over.id,
  facility_id: FAC,
  date: "2026-05-01",
  period_start: "2026-05-01",
  period_end: "2026-05-31",
  invoice_type: "standard",
  status: "open",
  total: 0,
  amount_paid: 0,
  credits_applied: 0,
  write_offs_applied: 0,
  ...over,
});
const pay = (over) => ({ method: "check", payment_date: "2026-05-10", notes: "", ...over });

describe("invoice parts", () => {
  it("partial write-off: paid + written off = total, nothing owed", () => {
    const i = inv({ id: "a", total: 3742, amount_paid: 1242, write_offs_applied: 2500, status: "paid" });
    expect(invoiceWriteOff(i)).toBe(2500);
    expect(invoiceBalance(i)).toBe(0);
    expect(invoiceStatus(i)).toBe("Written off");
  });
  it("full write-off status with no write_offs_applied writes off what was not paid", () => {
    const i = inv({ id: "b", total: 3000, amount_paid: 500, status: "write_off" });
    expect(invoiceWriteOff(i)).toBe(2500);
    expect(invoiceBalance(i)).toBe(0);
    expect(invoiceStatus(i)).toBe("Written off");
  });
  it("credits reduce the balance", () => {
    const i = inv({ id: "c", total: 1000, amount_paid: 400, credits_applied: 100 });
    expect(invoiceCreditsApplied(i)).toBe(100);
    expect(invoiceBalance(i)).toBe(500);
    expect(invoiceStatus(i)).toBe("Partial");
  });
  it("a partial write-off with money still owed stays Partial", () => {
    const i = inv({ id: "d", total: 1000, amount_paid: 0, write_offs_applied: 300 });
    expect(invoiceBalance(i)).toBe(700);
    expect(invoiceStatus(i)).toBe("Partial");
  });
  it("outstanding by month leaves out a settled written-off invoice", () => {
    const rows = outstandingByMonth([inv({ id: "e", total: 3742, amount_paid: 1242, write_offs_applied: 2500, status: "paid" })]);
    expect(rows).toEqual([]);
  });
});

describe("buildAccountStatement with write-offs and credits", () => {
  it("Balance Due matches the invoice balance due and shows the write-off line", () => {
    const invoices = [
      inv({ id: "a", number: "435114-XX", total: 3742, amount_paid: 1242, write_offs_applied: 2500, status: "paid" }),
      inv({ id: "b", number: "200-XX", total: 1000, period_start: "2026-06-01", date: "2026-06-01" }),
    ];
    const payments = [pay({ id: "p1", invoice_id: "a", amount: 1242, reference_number: "12345" })];
    const s = buildAccountStatement(invoices, payments, { year: 2026 });
    const sec = s.sections[0];
    expect(sec.adjustments).toHaveLength(1);
    expect(sec.adjustments[0]).toMatchObject({ kind: "write_off", label: "Write-off", number: "435114-XX", amount: 2500 });
    expect(sec.subtotal.totalWriteOffs).toBe(2500);
    expect(sec.subtotal.balance).toBe(1000);
    expect(s.totals.totalWriteOffs).toBe(2500);
    expect(s.totals.totalCredits).toBe(0);
    expect(s.totals.balanceDue).toBe(1000);
    const owed = invoices.reduce((t, i) => t + Math.max(0, invoiceBalance(i)), 0);
    expect(s.totals.balanceDue).toBe(owed);
    expect(sec.charges.find((c) => c.id === "a").status).toBe("Written off");
  });

  it("an applied credit memo is not counted twice", () => {
    const invoices = [
      inv({ id: "t", total: 555.56, credits_applied: 555.56, status: "paid" }),
      inv({ id: "m", invoice_type: "credit_memo", status: "credit_memo", total: -555.56, applied_to_invoice_id: "t" }),
    ];
    const s = buildAccountStatement(invoices, [], { year: 2026 });
    const sec = s.sections[0];
    expect(sec.charges.map((c) => c.id)).toEqual(["t"]);
    expect(sec.adjustments).toHaveLength(1);
    expect(sec.adjustments[0]).toMatchObject({ kind: "credit", amount: 555.56 });
    expect(s.totals.balanceDue).toBe(0);
  });

  it("an unapplied credit memo still lowers the balance, as a credit line", () => {
    const invoices = [
      inv({ id: "x", total: 800 }),
      inv({ id: "m", invoice_type: "credit_memo", status: "credit_memo", total: -100 }),
    ];
    const s = buildAccountStatement(invoices, [], { year: 2026 });
    expect(s.sections[0].charges.map((c) => c.id)).toEqual(["x"]);
    expect(s.totals.totalCredits).toBe(100);
    expect(s.totals.balanceDue).toBe(700);
  });

  it("a bad-debt write-off (its own row + the target's write_offs_applied) is subtracted once", () => {
    // Shape written by CreditMemoDialog's Write-Off path.
    const invoices = [
      inv({ id: "A", total: 1000, amount_paid: 200, write_offs_applied: 300 }),
      inv({ id: "W", invoice_type: "write_off", status: "write_off", total: -300, balance: -300 }),
    ];
    const payments = [pay({ id: "p", invoice_id: "A", amount: 200, reference_number: "555" })];
    const s = buildAccountStatement(invoices, payments, { year: 2026 });
    const sec = s.sections[0];
    expect(sec.charges.map((c) => c.id)).toEqual(["A"]);
    expect(sec.adjustments.map((a) => a.kind)).toEqual(["write_off"]);
    expect(s.totals.totalWriteOffs).toBe(300);
    expect(s.totals.balanceDue).toBe(500);
    expect(sec.outstanding.map((r) => r.balance)).toEqual([500]);
  });

  it("a full bad-debt write-off leaves nothing owed, not a credit", () => {
    const invoices = [
      inv({ id: "A", total: 1000, amount_paid: 200, write_offs_applied: 800, status: "write_off" }),
      inv({ id: "W", invoice_type: "write_off", status: "write_off", total: -800 }),
    ];
    const payments = [pay({ id: "p", invoice_id: "A", amount: 200, reference_number: "555" })];
    const s = buildAccountStatement(invoices, payments, { year: 2026 });
    expect(s.totals.balanceDue).toBe(0);
  });

  it("a write_off status invoice owes exactly $0 even if more was recorded", () => {
    const i = inv({ id: "o", total: 1000, amount_paid: 400, write_offs_applied: 800, status: "write_off" });
    expect(invoiceWriteOff(i)).toBe(600);
    expect(invoiceBalance(i)).toBe(0);
  });

  it("a credit memo marked only by status is still not counted twice", () => {
    const invoices = [
      inv({ id: "t", total: 500, credits_applied: 100 }),
      inv({ id: "m", invoice_type: null, status: "credit_memo", total: -100, applied_to_invoice_id: "t" }),
    ];
    const s = buildAccountStatement(invoices, [], { year: 2026 });
    expect(s.sections[0].charges.map((c) => c.id)).toEqual(["t"]);
    expect(s.totals.balanceDue).toBe(400);
  });

  it("void invoices carry no write-off or credit line", () => {
    const s = buildAccountStatement(
      [inv({ id: "v", status: "void", total: 500, credits_applied: 500 })],
      [],
      { year: 2026 },
    );
    expect(s.sections[0].adjustments).toEqual([]);
    expect(s.totals.balanceDue).toBe(0);
  });

  it("a statement with no credits or write-offs is unchanged", () => {
    const invoices = [inv({ id: "a", total: 2000, amount_paid: 500 })];
    const payments = [pay({ id: "p", invoice_id: "a", amount: 500, reference_number: "777" })];
    const s = buildAccountStatement(invoices, payments, { year: 2026 });
    expect(s.sections[0].adjustments).toEqual([]);
    expect(s.totals).toEqual({ totalCharges: 2000, totalPaymentsApplied: 500, totalCredits: 0, totalWriteOffs: 0, balanceDue: 1500 });
  });

  it("the PDF renders the credits & write-offs block", () => {
    const invoices = [inv({ id: "a", number: "435114-XX", total: 3742, amount_paid: 1242, write_offs_applied: 2500, status: "paid" })];
    const payments = [pay({ id: "p1", invoice_id: "a", amount: 1242, reference_number: "12345" })];
    const statement = buildAccountStatement(invoices, payments, { year: 2026 });
    const doc = generateStatementPdf({ resident: { first_name: "A", last_name: "B" }, statementDate: "2026-12-26", statement });
    const text = doc.output();
    expect(text).toContain("Credits & Write-offs");
    expect(text).toContain("Write-offs");
    expect(text).toContain("2,500.00");
  });
});
