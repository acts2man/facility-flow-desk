import { describe, it, expect } from "vitest";
import { describeFinalInvoice } from "@/lib/transferFinalInvoice";

describe("describeFinalInvoice (Transfer dialog summary)", () => {
  it("returns null when there is no final_invoice", () => {
    expect(describeFinalInvoice(null)).toBeNull();
    expect(describeFinalInvoice(undefined)).toBeNull();
  });

  it("an overlap skip shows the database's own sentence as a warning", () => {
    const msg = "Final invoice NOT created for MasterCare Long-Term (2026-12-01 to 2026-12-30, $4184.03): those days are already on invoice LLC0001-INV-2026-0262 (2026-12-01 to 2026-12-31, $4323.50). Nothing was voided or credited. Accounting has been alerted to review.";
    const r = describeFinalInvoice({ success: true, invoices_generated: 0, invoices_skipped: 1, invoices_overlap_skipped: 1, message: msg });
    expect(r.level).toBe("warning");
    expect(r.text).toBe(msg);
  });

  it("an overlap skip alongside a created invoice says both", () => {
    const r = describeFinalInvoice({ success: true, invoices_generated: 1, invoices_overlap_skipped: 1, message: "X." });
    expect(r.level).toBe("warning");
    expect(r.text).toContain("X.");
    expect(r.text).toContain("1 other final invoice(s) were created.");
  });

  it("a failed generation is a warning, not 'processed'", () => {
    const r = describeFinalInvoice({ success: false, error: "boom" });
    expect(r.level).toBe("warning");
    expect(r.text).toContain("could not be created");
    expect(r.text).toContain("boom");
    expect(r.text).not.toContain("processed");
  });

  it("keeps the three old wordings for the normal cases", () => {
    expect(describeFinalInvoice({ invoice_number: "LLC0001-INV-2026-0300" }))
      .toEqual({ level: "info", text: "Final invoice #LLC0001-INV-2026-0300 created at the old facility." });
    expect(describeFinalInvoice({ success: true, invoices_generated: 2, invoices_skipped: 1 }))
      .toEqual({ level: "info", text: "2 final invoice(s) generated, 1 skipped." });
    expect(describeFinalInvoice({ success: true }))
      .toEqual({ level: "info", text: "Final invoice processed at the old facility." });
  });

  it("an overlap count of zero does not warn", () => {
    expect(describeFinalInvoice({ success: true, invoices_generated: 1, invoices_skipped: 0, invoices_overlap_skipped: 0 }).level).toBe("info");
  });
});
