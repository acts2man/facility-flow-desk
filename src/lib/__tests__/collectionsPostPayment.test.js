import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  caseInvoicesToPrefill,
  effortMethodFromPostMethod,
  effortFromPostedPayment,
} from "../collectionsPostPayment";

const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../..", p), "utf8");

describe("caseInvoicesToPrefill", () => {
  const P1 = "payer-1", P2 = "payer-2";
  const invoices = [
    { id: "a", date: "2026-11-01", balance: 100, status: "overdue", payer_alias_id: P1, llc_id: "L1" },
    { id: "b", date: "2026-10-01", balance: 50, status: "open", payer_alias_id: P1, llc_id: "L1" },
    { id: "c", date: "2026-09-01", balance: 0, status: "paid", payer_alias_id: P1, llc_id: "L1" },
    { id: "d", date: "2026-09-15", balance: 70, status: "open", payer_alias_id: P2, llc_id: "L1" },
    { id: "e", date: "2026-08-01", balance: 30, status: "open", payer_alias_id: P1, llc_id: "L1", invoice_type: "credit_memo" },
    { id: "f", date: "2026-08-02", balance: 30, status: "open", payer_alias_id: P1, llc_id: "L1", is_soft_deleted: true },
    { id: "g", date: "2026-08-03", balance: 30, status: "void", payer_alias_id: P1, llc_id: "L1" },
    { id: "h", date: "2026-08-04", balance: 30, status: "open", payer_alias_id: P1, llc_id: "L2" },
  ];
  it("keeps only the case payer's open invoices with a balance, oldest first", () => {
    expect(caseInvoicesToPrefill(invoices, { payer_alias_id: P1, llc_id: "L1" }).map((i) => i.id)).toEqual(["b", "a"]);
  });
  it("offers every open invoice when the case has no payer", () => {
    expect(caseInvoicesToPrefill(invoices, { payer_alias_id: null, llc_id: "L1" }).map((i) => i.id)).toEqual(["d", "b", "a"]);
  });
  it("handles empty input", () => {
    expect(caseInvoicesToPrefill(undefined, {})).toEqual([]);
  });
});

describe("effortFromPostedPayment", () => {
  it("records applied + held, not PNI", () => {
    expect(effortFromPostedPayment({ appliedTotal: 600, heldTotal: 50, pniTotal: 25, method: "check", referenceNumber: "1042" }))
      .toEqual({ amount_collected: "650.00", payment_method: "check", payment_reference: "1042", posted_in_crm: true });
  });
  it("posts nothing when nothing reached the resident", () => {
    expect(effortFromPostedPayment({ appliedTotal: 0, heldTotal: 0, pniTotal: 40 }).posted_in_crm).toBe(false);
  });
  it("maps methods onto the Log Contact list", () => {
    expect(effortMethodFromPostMethod("wire")).toBe("ach");
    expect(effortMethodFromPostMethod("credit_card")).toBe("card");
    expect(effortMethodFromPostMethod("cash_check_undeposited")).toBe("cash");
    expect(effortMethodFromPostMethod("other")).toBe("");
  });
});

describe("wiring", () => {
  const log = read("src/components/collections/LogContactDialog.jsx");
  const post = read("src/components/billing/PostPaymentSplitDialog.jsx");
  it("Log Contact opens Post Payment and logs one effort from what was posted", () => {
    expect(log).toMatch(/<PostPaymentFromCaseDialog/);
    expect(log).toMatch(/saveMutation\.mutate\(overrides\)/);
    expect(log).toMatch(/label: "Payment received"/);
  });
  it("Post Payment only reports back; posting is unchanged", () => {
    expect(post).toMatch(/onPosted\?\.\(\{ \.\.\.res, method, referenceNumber, paymentDate \}\)/);
  });
});
