import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { invoiceDeleteBlockedMessage } from "@/lib/invoiceDelete";

describe("invoiceDeleteBlockedMessage", () => {
  it("names the invoice and says why in plain words", () => {
    const m = invoiceDeleteBlockedMessage({ number: "155232" }, 1);
    expect(m).toContain("Invoice #155232 has a payment recorded on it");
    expect(m).toContain("void its payment in Payment History, then use Void");
    expect(m).not.toMatch(/foreign key|fkey/i);
  });
  it("counts several payments", () => {
    expect(invoiceDeleteBlockedMessage({ number: "X" }, 3)).toContain("has 3 payments");
  });
  it("InvoiceList checks payments before deleting and audits only after the delete", () => {
    const src = fs.readFileSync("src/components/billing/InvoiceList.jsx", "utf8");
    const start = src.indexOf("const deleteMutation");
    const body = src.slice(start, src.indexOf("const discardDraftMutation"));
    expect(body.indexOf("AccountingPayment.filter")).toBeGreaterThan(-1);
    expect(body.indexOf("AccountingPayment.filter")).toBeLessThan(body.indexOf("AccountingInvoice.delete"));
    expect(body.indexOf("AccountingInvoice.delete")).toBeLessThan(body.indexOf("logBillingAudit"));
  });
});
