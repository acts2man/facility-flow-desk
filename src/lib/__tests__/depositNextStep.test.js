import { describe, it, expect } from "vitest";
import {
  NEXT_STEP,
  RECONCILE_WINDOW_DAYS,
  buildReconcileIndex,
  buildInvoiceBalanceIndex,
  depositHasReconcileCandidate,
  depositHasInvoiceMatch,
  isCodeDeposit,
  computeNextStep,
  emptyNextStepCounts,
} from "@/lib/depositNextStep";

const A = "LLC-0002"; // Abundant Peace
const B = "LLC-0003"; // Golden Heritage

const dep = (over = {}) => ({
  id: "d",
  amount: 500,
  llc_id: A,
  transaction_date: "2026-03-16",
  description: "",
  ...over,
});

const pay = (over = {}) => ({
  id: "p",
  amount: 500,
  llc_id: A,
  payment_date: "2026-03-16",
  bank_transaction_id: null,
  cash_not_deposited: false,
  is_soft_deleted: false,
  ...over,
});

const pni = (over = {}) => ({
  id: "n",
  amount: 500,
  llc_id: A,
  transaction_date: "2026-03-16",
  txn_type: "deposit",
  bank_transaction_id: null,
  written_off_at: null,
  voided_at: null,
  deleted_at: null,
  cash_not_deposited: false,
  ...over,
});

const inv = (over = {}) => ({
  id: "i",
  status: "open",
  balance: 500,
  llc_id: A,
  ...over,
});

describe("buildReconcileIndex + depositHasReconcileCandidate", () => {
  it("matches a same-amount, same-LLC payment on the deposit date", () => {
    const idx = buildReconcileIndex({ payments: [pay()], pniTransactions: [] });
    expect(depositHasReconcileCandidate(dep(), idx)).toBe(true);
  });

  it("matches a live PNI deposit the same way", () => {
    const idx = buildReconcileIndex({ payments: [], pniTransactions: [pni()] });
    expect(depositHasReconcileCandidate(dep(), idx)).toBe(true);
  });

  it("accepts a candidate exactly on the 14-day edge, either direction", () => {
    const idx = buildReconcileIndex({
      payments: [pay({ id: "before", payment_date: "2026-03-02" })], // 14 days before
      pniTransactions: [pni({ id: "after", transaction_date: "2026-03-30" })], // 14 days after
    });
    expect(depositHasReconcileCandidate(dep(), idx)).toBe(true);
    expect(RECONCILE_WINDOW_DAYS).toBe(14);
  });

  it("rejects a candidate 15 days away", () => {
    const idx = buildReconcileIndex({ payments: [pay({ payment_date: "2026-03-31" })] });
    expect(depositHasReconcileCandidate(dep(), idx)).toBe(false);
  });

  it("rejects a same-amount candidate in a different LLC", () => {
    const idx = buildReconcileIndex({ payments: [pay({ llc_id: B })] });
    expect(depositHasReconcileCandidate(dep(), idx)).toBe(false);
  });

  it("rejects a different amount", () => {
    const idx = buildReconcileIndex({ payments: [pay({ amount: 499.99 })] });
    expect(depositHasReconcileCandidate(dep(), idx)).toBe(false);
  });

  it("ignores already-linked, soft-deleted, and cash-not-deposited payments", () => {
    const idx = buildReconcileIndex({
      payments: [
        pay({ id: "linked", bank_transaction_id: "bt1" }),
        pay({ id: "soft", is_soft_deleted: true }),
        pay({ id: "cnd", cash_not_deposited: true }),
      ],
    });
    expect(depositHasReconcileCandidate(dep(), idx)).toBe(false);
  });

  it("ignores non-live PNI rows (written off / voided / purchase / cash-not-deposited)", () => {
    const idx = buildReconcileIndex({
      pniTransactions: [
        pni({ id: "wo", written_off_at: "2026-04-01" }),
        pni({ id: "void", voided_at: "2026-04-01" }),
        pni({ id: "purchase", txn_type: "purchase" }),
        pni({ id: "cnd", cash_not_deposited: true }),
      ],
    });
    expect(depositHasReconcileCandidate(dep(), idx)).toBe(false);
  });

  it("never matches a deposit with no LLC or no date", () => {
    const idx = buildReconcileIndex({ payments: [pay()] });
    expect(depositHasReconcileCandidate(dep({ llc_id: null }), idx)).toBe(false);
    expect(depositHasReconcileCandidate(dep({ transaction_date: null }), idx)).toBe(false);
  });
});

describe("buildInvoiceBalanceIndex + depositHasInvoiceMatch", () => {
  it("matches an open invoice with an equal balance in the same LLC", () => {
    const idx = buildInvoiceBalanceIndex([inv()]);
    expect(depositHasInvoiceMatch(dep(), idx)).toBe(true);
  });

  it("matches an overdue invoice too", () => {
    const idx = buildInvoiceBalanceIndex([inv({ status: "overdue" })]);
    expect(depositHasInvoiceMatch(dep(), idx)).toBe(true);
  });

  it("ignores paid / zero-balance / other-LLC / wrong-amount invoices", () => {
    const idx = buildInvoiceBalanceIndex([
      inv({ id: "paid", status: "paid" }),
      inv({ id: "zero", balance: 0 }),
      inv({ id: "otherllc", llc_id: B }),
      inv({ id: "wrongamt", balance: 501 }),
    ]);
    expect(depositHasInvoiceMatch(dep(), idx)).toBe(false);
  });
});

describe("isCodeDeposit", () => {
  it.each([
    ["ACH CREDIT PURCHASE RETURN VENDOR", true],
    ["POS REFUND STARBUCKS", true],
    ["MASTERCARE ACCTVERIFY 0.02", true],
    ["purchase return lowercase", true],
    ["MASTERCARE, INC BILL_PAY 010826", false],
    ["", false],
  ])("classifies %s -> %s", (description, expected) => {
    expect(isCodeDeposit({ description })).toBe(expected);
  });
});

describe("computeNextStep priority", () => {
  const reconcileIndex = buildReconcileIndex({ payments: [pay()] });
  const invoiceIndex = buildInvoiceBalanceIndex([inv()]);

  it("Reconcile wins over an invoice match at the same amount", () => {
    expect(computeNextStep(dep(), { reconcileIndex, invoiceIndex })).toBe(NEXT_STEP.RECONCILE);
  });

  it("Match to invoice when there is no payment but an invoice balances", () => {
    expect(
      computeNextStep(dep(), { reconcileIndex: buildReconcileIndex({}), invoiceIndex }),
    ).toBe(NEXT_STEP.MATCH);
  });

  it("Code wins over research but loses to a payment or invoice", () => {
    const d = dep({ description: "PURCHASE RETURN" });
    expect(computeNextStep(d, { reconcileIndex: buildReconcileIndex({}), invoiceIndex: buildInvoiceBalanceIndex([]) }))
      .toBe(NEXT_STEP.CODE);
    // A refund-worded deposit that ALSO has a payment still reconciles first.
    expect(computeNextStep(d, { reconcileIndex, invoiceIndex })).toBe(NEXT_STEP.RECONCILE);
  });

  it("Needs research when nothing lines up", () => {
    expect(
      computeNextStep(dep({ description: "UNKNOWN WIRE" }), {
        reconcileIndex: buildReconcileIndex({}),
        invoiceIndex: buildInvoiceBalanceIndex([]),
      }),
    ).toBe(NEXT_STEP.RESEARCH);
  });
});

describe("emptyNextStepCounts", () => {
  it("has a zero for every step", () => {
    expect(emptyNextStepCounts()).toEqual({ reconcile: 0, match: 0, code: 0, research: 0 });
  });
});
