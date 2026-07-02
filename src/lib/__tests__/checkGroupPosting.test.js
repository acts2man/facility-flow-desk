import { describe, it, expect } from "vitest";
import {
  computeMixedCheckSplit,
  needsCheckGroupId,
  genCheckGroupId,
  computeSectionSplit,
  computeCheckReconciliation,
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

  // Multi-resident: the decision is (Σ payment rows) + (Σ PNI rows) > 1.
  it("no group for a lone single-resident, single-invoice row (pniRowCount 0)", () => {
    expect(needsCheckGroupId({ paymentRowCount: 1, pniRowCount: 0 })).toBe(false);
  });
  it("group when two residents each get one invoice row", () => {
    expect(needsCheckGroupId({ paymentRowCount: 2, pniRowCount: 0 })).toBe(true);
  });
  it("group when one invoice row + one PNI row across sections", () => {
    expect(needsCheckGroupId({ paymentRowCount: 1, pniRowCount: 1 })).toBe(true);
  });
  it("group when a single section has one held-remainder row + one PNI row", () => {
    // e.g. a resident whose whole subtotal is a PNI deposit is disallowed, but a
    // partial PNI leaving cash on account is: 1 payment row (remainder) + 1 PNI.
    expect(needsCheckGroupId({ paymentRowCount: 1, pniRowCount: 1 })).toBe(true);
  });
  it("no group when a single section produces exactly one row total", () => {
    expect(needsCheckGroupId({ paymentRowCount: 1, pniRowCount: 0 })).toBe(false);
    expect(needsCheckGroupId({ paymentRowCount: 0, pniRowCount: 1 })).toBe(false);
  });
});

describe("computeSectionSplit", () => {
  it("subtotal = allocated + PNI + remainder (fully allocated, no PNI)", () => {
    const s = computeSectionSplit({ subtotal: 1440, allocated: 1440, pniPortion: 0 });
    expect(s.invoiceBudget).toBe(1440);
    expect(s.remainder).toBe(0);
    expect(s.hasRemainder).toBe(false);
    expect(s.isOverAllocated).toBe(false);
    expect(s.isValid).toBe(true);
    expect(s.pniValid).toBe(true); // no PNI is a valid state
  });

  it("carves PNI out of the subtotal (Echols $1,440 = $1,200 invoices + $240 PNI)", () => {
    const s = computeSectionSplit({ subtotal: 1440, allocated: 1200, pniPortion: 240 });
    expect(s.invoiceBudget).toBe(1200); // 1440 - 240
    expect(s.remainder).toBe(0);
    expect(s.pniValid).toBe(true);
    expect(s.isValid).toBe(true);
  });

  it("unallocated subtotal is held as this resident's cash on account", () => {
    // "Breakdown unknown" case: enter $2,145, allocate nothing.
    const s = computeSectionSplit({ subtotal: 2145, allocated: 0, pniPortion: 0 });
    expect(s.remainder).toBe(2145);
    expect(s.hasRemainder).toBe(true);
    expect(s.isOverAllocated).toBe(false);
    expect(s.isValid).toBe(true);
  });

  it("partial allocation leaves the rest as cash on account", () => {
    const s = computeSectionSplit({ subtotal: 2145, allocated: 1000, pniPortion: 0 });
    expect(s.remainder).toBe(1145);
    expect(s.hasRemainder).toBe(true);
    expect(s.isValid).toBe(true);
  });

  it("flags over-allocation (allocated + PNI exceeds subtotal)", () => {
    const s = computeSectionSplit({ subtotal: 1440, allocated: 1300, pniPortion: 200 });
    expect(s.remainder).toBeCloseTo(-60, 5); // 1440 - 200 - 1300
    expect(s.isOverAllocated).toBe(true);
    expect(s.isValid).toBe(false);
  });

  it("rejects a PNI portion equal to or above the subtotal", () => {
    expect(computeSectionSplit({ subtotal: 500, pniPortion: 500 }).pniValid).toBe(false);
    expect(computeSectionSplit({ subtotal: 500, pniPortion: 600 }).pniValid).toBe(false);
    expect(computeSectionSplit({ subtotal: 500, pniPortion: 100 }).pniValid).toBe(true);
  });

  it("a zero/negative subtotal is not a postable section", () => {
    expect(computeSectionSplit({ subtotal: 0, allocated: 0 }).isValid).toBe(false);
  });

  it("tolerates float noise within a half cent", () => {
    const s = computeSectionSplit({ subtotal: 1440.01, allocated: 1200.01, pniPortion: 240 });
    expect(s.remainder).toBe(0);
    expect(s.hasRemainder).toBe(false);
    expect(s.isOverAllocated).toBe(false);
    expect(s.isValid).toBe(true);
  });
});

describe("computeCheckReconciliation", () => {
  it("balances when the check total equals the sum of section subtotals", () => {
    // The CEPS example: $1,440 Echols + $2,145 Ferguson = $3,585 check.
    const sections = [
      computeSectionSplit({ subtotal: 1440, allocated: 1440 }),
      computeSectionSplit({ subtotal: 2145, allocated: 0 }), // held as cash
    ];
    const r = computeCheckReconciliation({ checkTotal: 3585, sectionSplits: sections });
    expect(r.sumSubtotals).toBe(3585);
    expect(r.difference).toBe(0);
    expect(r.matchesTotal).toBe(true);
    expect(r.sectionsValid).toBe(true);
    expect(r.isBalanced).toBe(true);
  });

  it("is out of balance when the check total ≠ Σ subtotals", () => {
    const sections = [
      computeSectionSplit({ subtotal: 1440, allocated: 1440 }),
      computeSectionSplit({ subtotal: 2145, allocated: 0 }),
    ];
    const r = computeCheckReconciliation({ checkTotal: 3600, sectionSplits: sections });
    expect(r.difference).toBeCloseTo(15, 5); // 3600 - 3585
    expect(r.matchesTotal).toBe(false);
    expect(r.isBalanced).toBe(false);
  });

  it("is out of balance when any section is over-allocated, even if the total matches", () => {
    const sections = [
      computeSectionSplit({ subtotal: 1440, allocated: 1500 }), // over-allocated
      computeSectionSplit({ subtotal: 2145, allocated: 0 }),
    ];
    const r = computeCheckReconciliation({ checkTotal: 3585, sectionSplits: sections });
    expect(r.matchesTotal).toBe(true);
    expect(r.sectionsValid).toBe(false);
    expect(r.isBalanced).toBe(false);
  });

  it("the degenerate single-section case still balances (check total = the one subtotal)", () => {
    const sections = [computeSectionSplit({ subtotal: 1000, allocated: 1000 })];
    const r = computeCheckReconciliation({ checkTotal: 1000, sectionSplits: sections });
    expect(r.isBalanced).toBe(true);
  });

  it("no sections is not balanced", () => {
    const r = computeCheckReconciliation({ checkTotal: 1000, sectionSplits: [] });
    expect(r.sectionsValid).toBe(false);
    expect(r.isBalanced).toBe(false);
  });

  it("tolerates float noise within a half cent on the total", () => {
    const sections = [
      computeSectionSplit({ subtotal: 1440.01, allocated: 1440.01 }),
      computeSectionSplit({ subtotal: 2145, allocated: 2145 }),
    ];
    const r = computeCheckReconciliation({ checkTotal: 3585.01, sectionSplits: sections });
    expect(r.matchesTotal).toBe(true);
    expect(r.isBalanced).toBe(true);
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
