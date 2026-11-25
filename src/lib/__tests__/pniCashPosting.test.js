import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { computeSectionSplit, needsCheckGroupId } from "../checkGroupPosting";
import { pniCashNeedsBank, pniCashCustodyValid, pniCashFields } from "../pniCashPosting";

describe("TKT-01061: PNI cash kept outside bank", () => {
  it("does not require a bank account for retained PNI cash", () => {
    expect(pniCashNeedsBank({ cashNotDeposited: true })).toBe(false);
    expect(pniCashNeedsBank({ cashNotDeposited: false })).toBe(true);
    expect(pniCashNeedsBank()).toBe(true);
  });
  it("writes the same cash fields on the PNI portion as the invoice portion", () => {
    expect(pniCashFields({
      cashNotDeposited: true, cashTakenBy: "Cash custodian",
      cashDisposition: "owner_draw",
    })).toEqual({
      cash_not_deposited: true,
      cash_taken_by: "Cash custodian",
      cash_disposition: "owner_draw",
    });
  });
  it("leaves normal PNI deposits unchanged", () => {
    expect(pniCashFields({ cashNotDeposited: false, cashTakenBy: null })).toEqual({});
  });
  it("refuses missing, envelope, or unknown custody for a mixed cash check", () => {
    for (const cashTakenBy of [null,"","Placed in envelope for pickup later (MJ)"]) {
      expect(pniCashCustodyValid({
        cashNotDeposited: true, hasPni: true,
        cashTakenBy, cashDisposition: "1099",
      })).toBe(false);
      expect(() => pniCashFields({
        cashNotDeposited: true, cashTakenBy, cashDisposition: "1099",
      })).toThrow("Select a named cash custodian");
    }
    expect(pniCashCustodyValid({
      cashNotDeposited: true, hasPni: true,
      cashTakenBy: "Cash custodian", cashDisposition: "unsupported",
    })).toBe(false);
  });
  it("allows ordinary invoice-only and non-retained PNI flows", () => {
    expect(pniCashCustodyValid({
      cashNotDeposited: true, hasPni: false,
    })).toBe(true);
    expect(pniCashCustodyValid({
      cashNotDeposited: false, hasPni: true,
    })).toBe(true);
    expect(pniCashCustodyValid({
      cashNotDeposited: true, hasPni: true,
      cashTakenBy: "Cash custodian", cashDisposition: "1099",
    })).toBe(true);
  });
});

describe("mixed check post payment integration wiring", () => {
  const source = readFileSync(new URL("../../components/billing/PostPaymentSplitDialog.jsx", import.meta.url), "utf8");
  it("does not prevent an operator from selecting both PNI and cash retained", () => {
    expect(source).not.toContain("disabled={cashNotDeposited}");
    expect(source).not.toContain("disabled={anyPniEnabled}");
    expect(source).toContain("pniCashCustodyValid({ cashNotDeposited, hasPni: anyPniEnabled");
  });
  it("propagates the cash flag to the separately created PNI row", () => {
    const create = source.slice(source.indexOf("base44.entities.PniTransaction.create({"),
      source.indexOf("createdPniTxns.push"));
    expect(create).toContain("...pniCashFields({ cashNotDeposited, cashTakenBy, cashDisposition })");
    expect(create).toContain("check_group_id: checkGroupId");
    expect(create).toContain("llc_id: residentLlc");
  });
  it("keeps invoice payment cash posting and no-LLC guessing checks in place", () => {
    expect(source).toContain("applyDepositAcrossInvoices({");
    expect(source).toContain("cashNotDeposited,");
    expect(source).toContain("if (residentLlc !== target.llcId)");
    expect(source).toContain("pniCashNeedsBank({ cashNotDeposited }) && !t.hasBank");
    expect(source).toContain("const manualUnroutable = !cashNotDeposited && llcBuckets.some");
  });
});

describe("mixed-check arithmetic invariants (synthetic only)", () => {
  it("preserves $1050 = $1000 invoice + $50 PNI with no remainder", () => {
    const split = computeSectionSplit({ subtotal: 1050, allocated: 1000, pniPortion: 50 });
    expect(split.isValid).toBe(true);
    expect(split.remainder).toBe(0);
    expect(split.invoiceBudget).toBe(1000);
    expect(needsCheckGroupId({ paymentRowCount: 1, pniRowCount: 1 })).toBe(true);
  });
  it("refuses overallocated mixed check rather than silently moving money", () => {
    const split = computeSectionSplit({ subtotal: 1050, allocated: 1025, pniPortion: 50 });
    expect(split.isOverAllocated).toBe(true);
    expect(split.isValid).toBe(false);
  });
  it("preserves banked PNI default and cash-retained PNI marking", () => {
    expect(pniCashFields({ cashNotDeposited: false })).toEqual({});
    expect(pniCashFields({ cashNotDeposited: true, cashTakenBy: "Custodian", cashDisposition: "1099" })).toMatchObject({
      cash_not_deposited: true, cash_taken_by: "Custodian", cash_disposition: "1099",
    });
  });
});

describe("PNI cash property cases", () => {
  for (const total of [0.01, 50, 1050, 1050.01]) {
    it(`never changes cash custody payload when processing a normal banked PNI amount ${total}`, () => {
      const split = computeSectionSplit({ subtotal: total, allocated: 0, pniPortion: total / 2 });
      expect(split.isOverAllocated).toBe(false);
      expect(split.invoiceBudget).toBeCloseTo(total - total / 2, 2);
      expect(pniCashFields({ cashNotDeposited: false, cashTakenBy: "Custodian", cashDisposition: "1099" })).toEqual({});
      expect(pniCashNeedsBank({ cashNotDeposited: false })).toBe(true);
      expect(pniCashNeedsBank({ cashNotDeposited: true })).toBe(false);
    });
  }
});
