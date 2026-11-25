import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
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
