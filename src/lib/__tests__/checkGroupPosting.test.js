import { describe, it, expect } from "vitest";
import {
  computeMixedCheckSplit,
  needsCheckGroupId,
  genCheckGroupId,
} from "@/lib/checkGroupPosting";

describe("computeMixedCheckSplit", () => {
  it("carves the PNI portion out of the check total (the $1,050 example)", () => {
    // Two $500 invoices + $50 PNI paid with one $1,050 check.
    const r = computeMixedCheckSplit({ checkTotal: 1050, pniPortion: 50, allocated: 1000 });
    expect(r.invoiceBudget).toBe(1000); // 1050 - 50
    expect(r.remaining).toBe(0);        // 1000 budget - 1000 allocated
    expect(r.isOverpayment).toBe(false);
    expect(r.isUnderallocated).toBe(false);
    expect(r.pniValid).toBe(true);
  });

  it("no PNI behaves exactly like the old total - allocated math", () => {
    const r = computeMixedCheckSplit({ checkTotal: 1000, pniPortion: 0, allocated: 1000 });
    expect(r.invoiceBudget).toBe(1000);
    expect(r.remaining).toBe(0);
    expect(r.isOverpayment).toBe(false);
    expect(r.pniValid).toBe(false); // no portion → not a valid PNI slice
  });

  it("under-allocation of the invoice budget is flagged", () => {
    // $1,050 check, $50 PNI → $1,000 budget, but $1,100 allocated to invoices.
    const r = computeMixedCheckSplit({ checkTotal: 1050, pniPortion: 50, allocated: 1100 });
    expect(r.isUnderallocated).toBe(true);
    expect(r.isOverpayment).toBe(false);
    expect(r.remaining).toBeCloseTo(-100, 5);
  });

  it("leftover after PNI + allocations is an overpayment (held as cash on account)", () => {
    // $1,050 check, $50 PNI → $1,000 budget, only $600 allocated → $400 remains.
    const r = computeMixedCheckSplit({ checkTotal: 1050, pniPortion: 50, allocated: 600 });
    expect(r.isOverpayment).toBe(true);
    expect(r.remaining).toBeCloseTo(400, 5);
  });

  it("rejects a PNI portion equal to or above the whole check", () => {
    expect(computeMixedCheckSplit({ checkTotal: 100, pniPortion: 100 }).pniValid).toBe(false);
    expect(computeMixedCheckSplit({ checkTotal: 100, pniPortion: 150 }).pniValid).toBe(false);
    expect(computeMixedCheckSplit({ checkTotal: 100, pniPortion: 0 }).pniValid).toBe(false);
    expect(computeMixedCheckSplit({ checkTotal: 100, pniPortion: 25 }).pniValid).toBe(true);
  });

  it("tolerates float noise within a half cent", () => {
    const r = computeMixedCheckSplit({ checkTotal: 1050.01, pniPortion: 50, allocated: 1000.01 });
    expect(r.remaining).toBe(0);
    expect(r.isOverpayment).toBe(false);
    expect(r.isUnderallocated).toBe(false);
  });
});

describe("needsCheckGroupId", () => {
  it("no group for a lone single-invoice payment with no PNI", () => {
    expect(needsCheckGroupId({ pniPortion: 0, paymentRowCount: 1 })).toBe(false);
  });
  it("group when a PNI portion exists, even with a single payment row", () => {
    expect(needsCheckGroupId({ pniPortion: 50, paymentRowCount: 1 })).toBe(true);
  });
  it("group when the check is split across multiple payment rows", () => {
    expect(needsCheckGroupId({ pniPortion: 0, paymentRowCount: 2 })).toBe(true);
  });
  it("no group for zero rows and no PNI", () => {
    expect(needsCheckGroupId({ pniPortion: 0, paymentRowCount: 0 })).toBe(false);
  });
});

describe("genCheckGroupId", () => {
  it("returns a valid v4-shaped uuid", () => {
    const id = genCheckGroupId();
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
  });
  it("returns distinct ids across calls", () => {
    expect(genCheckGroupId()).not.toBe(genCheckGroupId());
  });
});
