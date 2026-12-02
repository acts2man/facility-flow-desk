import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { isCollectibleInvoice, isInvoiceOnCollectionsHold } from "../collectionsPredicate";

const T = "2026-12-02";
const inv = (o = {}) => ({ status: "open", balance: 100, invoice_type: "standard", ...o });

describe("collections hold predicate", () => {
  it("held invoice is not collectible; unheld is", () => {
    expect(isCollectibleInvoice(inv({ collections_hold_until: T }), T)).toBe(false);
    expect(isCollectibleInvoice(inv({ collections_hold_until: "2026-12-10" }), T)).toBe(false);
    expect(isCollectibleInvoice(inv(), T)).toBe(true);
  });
  it("reappears after the hold date passes or hold cleared", () => {
    expect(isCollectibleInvoice(inv({ collections_hold_until: "2026-12-01" }), T)).toBe(true);
    expect(isCollectibleInvoice(inv({ collections_hold_until: null }), T)).toBe(true);
  });
  it("unheld behaviour unchanged", () => {
    expect(isCollectibleInvoice(inv({ status: "paid" }), T)).toBe(false);
    expect(isCollectibleInvoice(inv({ balance: 0 }), T)).toBe(false);
    expect(isCollectibleInvoice(inv({ invoice_type: "credit_memo" }), T)).toBe(false);
    expect(isCollectibleInvoice(inv({ status: "overdue" }), T)).toBe(true);
  });
  it("isInvoiceOnCollectionsHold", () => {
    expect(isInvoiceOnCollectionsHold(inv({ collections_hold_until: T }), T)).toBe(true);
    expect(isInvoiceOnCollectionsHold(inv({ collections_hold_until: "2026-12-01" }), T)).toBe(false);
    expect(isInvoiceOnCollectionsHold(null, T)).toBe(false);
  });
});

describe("views use the shared predicate", () => {
  const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  for (const p of [
    "components/billing/ResidentCollectionsTab.jsx",
    "components/collections/AddPTPDialog.jsx",
    "components/finance/ResidentsByBillingContact.jsx",
  ]) {
    it(p, () => {
      const s = read(p);
      expect(s).toMatch(/isCollectibleInvoice\(/);
      expect(s).toMatch(/@\/lib\/collectionsPredicate/);
    });
  }
  it("payment dialog warns without blocking", () => {
    const s = read("components/billing/ApplyPaymentDialog.jsx");
    expect(s).toMatch(/isInvoiceOnCollectionsHold\(invoice\)/);
    expect(s).toMatch(/Transfer pending/);
  });
});
